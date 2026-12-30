// What TMDB answers to a search somebody makes here: which films and shows have those words, and which film series is
// called that. One question names a whole page of results, where asking for each by its provider's name would be
// dozens. The search never waits for it (nameSearch.ts): the page asks for it afterwards, and it is kept.

import { calledSo } from '@broadcastr/core/lib/sameTitle'
import { fold } from '@broadcastr/core/lib/searchWords'
import type { Meta } from './meta'

const KEPT = 14 * 86400_000
/** Film series looked at for one search: "batman" is the name of several */
const SERIES = 2
/** Answers at hand without reading them from the disk */
const AT_HAND = 200

/** A title as TMDB's search has it: only what is kept */
export interface Hit {
  id: number
  title?: string
  name?: string
  poster_path?: string
  backdrop_path?: string
  release_date?: string
  first_air_date?: string
  vote_average?: number
  genre_ids?: number[]
}
export interface Answer {
  at: number
  movies: Hit[]
  series: Hit[]
  /** Film series, each in the order its films came out */
  sets: { name: string, films: { id: number, year: string }[] }[]
}

const brief = (r: Hit): Hit => ({
  id: r.id,
  title: r.title,
  name: r.name,
  poster_path: r.poster_path,
  backdrop_path: r.backdrop_path,
  release_date: r.release_date,
  first_air_date: r.first_air_date,
  vote_average: r.vote_average,
  genre_ids: r.genre_ids,
})

export class SearchTmdb {
  constructor (private readonly meta: Meta) {}

  private atHand = new Map<string, Answer | null>()
  private asking = new Map<string, Promise<Answer>>()
  private key = (q: string) => 'find:' + fold(q)

  get on () { return this.meta.on }

  /** The answer, if it was asked for lately. Asks nothing. */
  known (q: string): Answer | undefined {
    const key = this.key(q)
    let a = this.atHand.get(key)
    if (a === undefined) this.keep(key, a = this.meta.cacheGet<Answer>(key) ?? null)
    return a && Date.now() - a.at < KEPT ? a : undefined
  }
  private keep (key: string, a: Answer | null) {
    if (this.atHand.size >= AT_HAND) this.atHand.clear()
    this.atHand.set(key, a)
  }

  /** Asks TMDB, once however many ask at the same time */
  ask (q: string): Promise<Answer> {
    const known = this.known(q)
    if (known) return Promise.resolve(known)
    const key = this.key(q)
    let run = this.asking.get(key)
    if (!run) {
      run = this.fetch(fold(q)).then((a) => {
        this.meta.cachePut(key, a)
        this.keep(key, a)
        return a
      }).finally(() => this.asking.delete(key))
      this.asking.set(key, run)
    }
    return run
  }

  private async fetch (query: string): Promise<Answer> {
    const find = async (what: string) =>
      (await this.meta.ask<{ results?: Hit[] }>(`/search/${what}`, { query, include_adult: 'false' })).results ?? []
    const [movies, series, named] = await Promise.all([find('movie'), find('tv'), find('collection')])
    const called = named
      .map((c) => ({ id: c.id, name: fold(c.name ?? '').replace(/ collection$/, '') }))
      .filter((c) => calledSo(c.name, query))
      // (the one that is called just that before "… : the making of")
      .sort((a, b) => a.name.length - b.name.length)
      .slice(0, SERIES)
    // (searched for as "fast and furious", "The Fast and the Furious Collection" isn't found: the first film knows it)
    const first = called.length ? undefined : movies[0]
    if (first && calledSo(first.title ?? '', query)) {
      const film = await this.meta.ask<{ belongs_to_collection?: Hit | null }>(`/movie/${first.id}`, {})
      const of = film.belongs_to_collection
      if (of) called.push({ id: of.id, name: fold(of.name ?? '').replace(/ collection$/, '') })
    }
    const sets = await Promise.all(called.map(async ({ id, name }) => {
      const films = ((await this.meta.ask<{ parts?: Hit[] }>(`/collection/${id}`, {})).parts ?? [])
        .filter((f) => f.release_date)
        .sort((a, b) => a.release_date!.localeCompare(b.release_date!))
      return { name, films }
    }))
    const all = new Map<number, Hit>()
    for (const f of [...movies, ...sets.flatMap((s) => s.films)]) if (!all.has(f.id)) all.set(f.id, brief(f))
    return {
      at: Date.now(),
      movies: [...all.values()],
      series: series.map(brief),
      sets: sets.filter((s) => s.films.length > 1).map((s) => ({
        name: s.name, films: s.films.map((f) => ({ id: f.id, year: f.release_date!.slice(0, 4) })),
      })),
    }
  }
}

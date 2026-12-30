// Searching channels, movies and series by name. What makes it forgiving is in core/src/lib/searchWords.ts; the guide
// is searched by programmes.ts.

import type { Channel, Movie, Series } from '@broadcastr/core/types'
import { artFromTmdb } from '@broadcastr/core/lib/tmdb'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { fold, hasWords, meant, rank } from '@broadcastr/core/lib/searchWords'
import { calledSo, fits, named, titled } from '@broadcastr/core/lib/sameTitle'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { leadTag } from '@broadcastr/core/lib/leadTag'
import { setPreferredLang } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import { groupIdOf, type Lineup } from './lineup'
import type { Queries } from './queries'
import type { Meta } from './meta'
import type { Answer, SearchTmdb } from './searchTmdb'
import { paced, rowsOf } from './steps'
import type { Viewer } from './viewer'
import { channelsByIds, shownName } from '../db/rows'

/** A search of more words than this isn't put right: it is a sentence, and each word costs a look at every word */
const MOST_WORDS = 6

interface NameRow { id: string, name: string, source_id: string, year?: string | null }
const colsOf = (table: Table) => 'id, name, source_id' + (table === 'channels' ? '' : ', year')
/** The year a title is from, as its provider says or as its name ends */
const yearOf = (r: NameRow) => r.year || /\((\d{4})\)/.exec(r.name)?.[1] || ''

/** "EN - Batman 4K (1989) TIM BURTON" is Batman */
const bareName = (name: string) =>
  fold(name.slice(leadTag(name).length).replace(/(?:\s+(?:4k|uhd|fhd|hd))?\s*\((?:19|20)\d\d\).*$/i, '')) || fold(name)

/** So many titles answering equally well are in the order they came out; more than that is no series of films */
const FEW = 30
/** Titles compared with TMDB's answer for one search */
const MOST_COMPARED = 600

/**
 * A channel's or a title's id, its name made ready to be compared, its source, the year it is from, and its name
 * without the tag before it and what follows the year: how well it answers a search goes by that
 */
type Row = [id: string, name: string, source: string, year: string, bare: string]
type Table = 'channels' | 'movies' | 'series'
const KIND = { movies: 'movie', series: 'series' } as const

interface Found {
  channels: Channel[]
  movies: Movie[]
  series: Series[]
  /** Nothing was called what was typed: this, with a word put right, is what was searched for */
  meant?: string
  /** TMDB may have better names, posters and an order for these: ask `better` */
  more?: boolean
}

export class NameSearch {
  /** Set by the server: TMDB's side of it */
  tmdb?: { search: SearchTmdb, meta: Meta }

  constructor (private app: App, private queries: Queries, private lineup: Lineup) {}
  private get db () { return this.app.db }

  private index = new Map<string, { v: string, rows: Row[] }>()
  private searchIndex (table: Table) {
    const v = this.app.v(table)
    const hit = this.index.get(table)
    if (hit && hit.v === v) return hit.rows
    const rows: Row[] = []
    for (const r of this.db.stmt(
      `SELECT ${colsOf(table)} FROM ${table}`
    ).iterate() as Iterable<NameRow>) {
      rows.push(this.namedRow(table, r))
    }
    this.index.set(table, { v, rows })
    return rows
  }

  private vocabulary: { v: string, words: Map<string, number> } | null = null
  /** Every word the names of channels and titles have, with how many of them have it: what a typo is put right by */
  private wordsThereAre () {
    const v = this.app.v('channels', 'movies', 'series')
    if (this.vocabulary?.v !== v) {
      const words = new Map<string, number>()
      for (const table of ['channels', 'movies', 'series'] as const) {
        for (const [, name] of this.searchIndex(table)) {
          for (const w of name.split(' ')) if (w.length > 2) words.set(w, (words.get(w) ?? 0) + 1)
        }
      }
      this.vocabulary = { v, words }
    }
    return this.vocabulary.words
  }

  /** The names of everything, made ready for a search a little at a time */
  private namesReady = new Map<string, Promise<void>>()
  async first () {
    for (const table of ['channels', 'movies', 'series'] as const) {
      const v = this.app.v(table)
      if (this.index.get(table)?.v === v) continue
      const key = table + v
      let run = this.namesReady.get(key)
      if (!run) {
        run = paced(this.readNames(table, v)).finally(() => this.namesReady.delete(key))
        this.namesReady.set(key, run)
      }
      await run
    }
  }
  private * readNames (table: Table, v: string): Generator<undefined, void> {
    const rows: Row[] = []
    yield * rowsOf(this.db, table, colsOf(table), (r) => rows.push(this.namedRow(table, r as never)))
    this.index.set(table, { v, rows })
  }
  private namedRow (table: Table, r: NameRow): Row {
    // (a channel is found by what an admin called it as well)
    const shown = table === 'channels' ? shownName({ id: r.id, sourceId: r.source_id, name: r.name }) : r.name
    const name = fold(shown !== r.name ? shown + ' ' + r.name : r.name)
    return [r.id, name, r.source_id, yearOf(r), table === 'channels' ? name : bareName(r.name)]
  }

  /**
   * Channels, movies and series by name: forgiving of how a number, an accent or an apostrophe was written, the
   * best answer first. When there is nothing at all, a word that is in no name is put right by the nearest that
   * is, and `meant` says what was searched for in its place (core/src/lib/searchWords.ts).
   */
  search (viewer: Viewer, q: string, limit = 60): Found {
    const found = this.searchFor(viewer, q, limit)
    if (found.channels.length || found.movies.length || found.series.length) return found
    const words = fold(q).split(' ').filter(Boolean)
    const vocabulary = this.wordsThereAre()
    // (in any name, one way or another: also as two words of it that were typed as one)
    const known = (w: string) => (['movies', 'series', 'channels'] as const).some((table) =>
      this.searchIndex(table).some(([, name]) => hasWords(name, [w])))
    const right = words.length <= MOST_WORDS ? meant(words, known, vocabulary) : undefined
    if (!right) return found
    const again = this.searchFor(viewer, right.join(' '), limit)
    const any = again.channels.length || again.movies.length || again.series.length
    return any ? { ...again, meant: right.join(' ') } : found
  }

  /**
   * The same, once TMDB was asked: its titles, posters and series of films, for the titles a provider has written its
   * own way. What it says of them is kept, so the next search has it from the start.
   */
  async better (viewer: Viewer, q: string): Promise<Found> {
    const first = this.search(viewer, q)
    if (!first.more || !this.tmdb) return first
    const asked = first.meant ?? q
    this.learn(asked, await this.tmdb.search.ask(asked))
    return this.search(viewer, q)
  }

  /** The searches whose answer the titles there are now have been compared with */
  private compared = new Set<string>()
  private comparedKey = (q: string) => this.app.v('movies', 'series') + '|' + fold(q)

  /** Compares the titles a search finds with what TMDB found for it, and keeps what is beyond doubt */
  private learn (q: string, answer: Answer) {
    const { meta } = this.tmdb!
    const words = fold(q).split(' ')
    this.app.db.tx(() => {
      for (const table of ['movies', 'series'] as const) {
        const kind = KIND[table]
        const theirs = answer[table].map((hit) => {
          const art = artFromTmdb(hit, meta.tmdb.img)
          return { art, as: titled(art.title ?? '', art.year) }
        })
        let n = 0
        for (const [id, name, source] of theirs.length ? this.searchIndex(table) : []) {
          if (isOwnSource(source) || !hasWords(name, words)) continue
          if (++n > MOST_COMPARED) break
          const x = kind === 'movie' ? this.queries.movie(id) : this.queries.series(id)
          if (!x) continue
          const mine = named(x.name, x.year)
          let best: typeof theirs[number] | undefined
          let bestAt = 0
          for (const t of theirs) {
            const at = fits(kind, mine, t.as)
            if (at > bestAt) { best = t; bestAt = at }
          }
          const art = best && meta.learn(id, best.art)
          if (art) this.queries.copies.learned(kind, art)
        }
      }
    })
    if (this.compared.size > 2000) this.compared.clear()
    this.compared.add(this.comparedKey(q))
  }

  /**
   * Where each title found belongs, the best first. A series of films stays together, in the order they came out;
   * so do a few titles that answer equally well. Of many, those TMDB thinks of first.
   */
  private order (q: string, table: Table, found: { row: Row, at: number }[], answer: Answer | undefined) {
    if (table === 'channels') return found.sort((a, b) => a.at - b.at)
    const { byId } = this.queries.copies.tmdbIndex(KIND[table])
    // The place of each in its series: by its match, or by its year when it is called that and has none
    const place = new Map<string, number>()
    const best: number[] = []
    if (table === 'movies') {
      answer?.sets.forEach((set, n) => {
        const mine: { id: string, at: number }[] = []
        for (const { row: [id, , , year, bare], at } of found) {
          if (place.has(id)) continue
          const match = byId.get(id)
          const i = set.films.findIndex((f) => match ? f.id === match : f.year === year && calledSo(bare, q))
          if (i < 0) continue
          place.set(id, n * 1000 + i)
          mine.push({ id, at })
        }
        best[n] = Math.min(...mine.map((m) => m.at))
      })
    }
    const said = new Map(answer?.[table].map((h, i) => [h.id, i]))
    const alike = new Map<number, number>()
    for (const f of found) alike.set(f.at, (alike.get(f.at) ?? 0) + 1)
    const keyed = found.map((f) => {
      const p = place.get(f.row[0])
      const at = p === undefined ? f.at : best[Math.floor(p / 1000)]
      const then = p ?? (alike.get(f.at)! <= FEW ? Number(f.row[3]) || 9999 : said.get(byId.get(f.row[0]) ?? 0) ?? 9999)
      return { ...f, at, inSet: p === undefined ? 1 : 0, then }
    })
    return keyed.sort((a, b) => a.at - b.at || a.inSet - b.inSet || a.then - b.then
      || (a.row[4] < b.row[4] ? -1 : a.row[4] > b.row[4] ? 1 : 0))
  }

  private searchFor (viewer: Viewer, q: string, limit: number): Found {
    const s = fold(q)
    if (s.length < 2) return { channels: [], movies: [], series: [] }
    const ids = new Set(this.queries.catalog.enabledIds())
    const words = s.split(' ')
    const hidden = viewer.prefs.showHidden ? new Set<string>() : this.lineup.hidden
    // (what somebody may not see is left out before it is cut to so many, or nothing at all might be left)
    const answer = this.tmdb?.search.on ? this.tmdb.search.known(q) : undefined
    let theirs = false
    const find = <T>(table: Table, load: (id: string) => T | undefined, ok: (x: T) =>
    boolean) => {
      // The names first, which costs little, and the best of them before the rest; then as many as are wanted
      // of those somebody may see
      const found: { row: Row, at: number }[] = []
      // (a title is found by what TMDB calls it as well)
      const shown = table === 'channels' ? undefined : this.queries.copies.tmdbIndex(KIND[table]).shown
      for (const row of this.searchIndex(table)) {
        const [id, name, sid, , bare] = row
        if (!ids.has(sid) || hidden.has(id)) continue
        const title = shown?.get(id)?.folded
        const byName = hasWords(name, words)
        if (!byName && !(title && hasWords(title, words))) continue
        found.push({ row, at: Math.min(byName ? rank(bare, s, words) : 9, title ? rank(title, s, words) : 9) })
        if (table !== 'channels' && !isOwnSource(sid)) theirs = true
      }
      const hits: T[] = []
      for (const { row: [id] } of this.order(s, table, found, answer)) {
        const x = load(id)
        if (!x || !ok(x)) continue
        hits.push(x)
        if (hits.length >= limit) break
      }
      return hits
    }
    const p = viewer.prefs
    setPreferredLang(p.lang || 'en')
    // the same rules as the lists: kids profiles and "hide adult" leave out adult categories, and kids
    // profiles anything rated above their limit; locked things show with a lock
    const hideAdult = p.hideAdult || viewer.kids
    const levels = viewer.kids ? this.queries.parental.levels() : undefined
    const out = this.lineup.hiddenGroups
    const may = (kind: 'movie' | 'series') => (x: Movie | Series) =>
      !(hideAdult && ADULT.test(x.group)) && !out.has(groupIdOf(kind, x)) && this.queries.kidsOk(viewer, x, levels)
    // (your own have their proper names here as in the lists)
    const titleBy = <T extends Movie | Series>(load: (id: string) => T | undefined) => (id: string) => {
      const x = load(id)
      return x && this.queries.copies.matched(x)
    }
    const movies = find('movies', titleBy((id) => this.queries.movie(id)), may('movie'))
    const series = find('series', titleBy((id) => this.queries.series(id)), may('series'))
    const channels = this.queries.guides.withGuide(find('channels', (id) => channelsByIds(this.db, [id])[0], (c) =>
      !(hideAdult && ADULT.test(c.group)) && !out.has(groupIdOf('live', c))))
    // (nobody is sent to TMDB for a letter or two, or for what has its name from elsewhere)
    const more = theirs && s.length > 2 && !!this.tmdb?.search.on && !this.compared.has(this.comparedKey(q))
    return {
      ...(more ? { more } : {}),
      channels: this.queries.parental.markChannels(this.queries.versions.offerArchive(channels)),
      movies: this.queries.parental.markVod('movie', this.queries.copies.asTitles(viewer, 'movie', movies)),
      series: this.queries.parental.markVod('series', this.queries.copies.asTitles(viewer, 'series', series)),
    }
  }
}

// Posters & details for movies and series: the provider's own info first (Xtream get_vod_info /
// get_series_info), the library's local artwork / .nfo, then TMDB to fill what's missing.
// The TMDB key lives on the server, so every profile and device benefits from one lookup.

import { isOwnSource } from '@broadcastr/core/lib/util'
import type { Movie, Series } from '@broadcastr/core/types'
import { fromXtreamInfo, merge, type Art } from '@broadcastr/core/lib/artInfo'
import {
  titleQueries, cleanTitle, parseDetails, parsePerson, parseSeason, artFromTmdb, tmdbImg, normTitle,
  type Details, type Person, type EpisodeInfo, type Rec, type ImgFn,
} from '@broadcastr/core/lib/tmdb'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Queries } from './queries'
import { atOnce, paced } from './steps'
import type { Viewer } from './viewer'
import { xtreamFor } from '../import/xtream'
import { upstream } from '../net/fetch'
import { Pace } from '../net/pace'
import { tmdbKey, tmdbOn } from './tmdbKey'

const DAY = 86400_000
/** TMDB has nothing at that number */
class NotThere extends Error {}
const TMDB_PER_SECOND = 20
/**
 * What came from TMDB may be kept for six months (its terms of use, 1.C). It goes after four, as what a title gets
 * may have been up to two months old by then (`tmdbLookup`).
 */
const KEEP = 120 * DAY

export class Meta {
  readonly stats = {
    found: 0,
    missed: 0,
    errors: 0,
    /** requests sent to TMDB since the server started */
    requests: 0,
    /** times TMDB answered "too many requests" */
    refused: 0,
    lastError: '',
    recentMisses: [] as { kind: string, name: string, tried: string[] }[],
  }
  private noteMiss (kind: string, name: string, tried: string[]) {
    this.stats.recentMisses = [
      { kind, name, tried },
      ...this.stats.recentMisses.filter((m) => m.name !== name),
    ].slice(0, 25)
  }
  private active = 0
  private waiting: (() => void)[] = []
  private inflight = new Map<string, Promise<unknown>>()

  constructor (private app: App, private queries: Queries) {}
  private get db () { return this.app.db }

  get on () { return tmdbOn(this.app.settings) }
  private get api () { return (this.app.settings.tmdbApi.replace(/\/+$/, '') || 'https://api.themoviedb.org') + '/3' }
  get img (): ImgFn {
    return tmdbImg(this.app.settings.tmdbApi ? this.app.settings.tmdbApi.replace(/\/+$/, '') + '/t/p' : undefined)
  }

  /** A small queue so a screen full of missing posters doesn't fire 60 requests at once */
  private async slot<T> (fn: () => Promise<T>, urgent = false): Promise<T> {
    // A detail page someone is looking at jumps ahead of background poster lookups
    if (this.active >= (urgent ? 6 : 4)) {
      await new Promise<void>((r) => (urgent ? this.waiting.unshift(r) : this.waiting.push(r)))
    }
    this.active++
    try { return await fn() } finally { this.active--; this.waiting.shift()?.() }
  }

  /**
   * TMDB asks for no more than about 40 requests a second and to stop when it answers 429
   * (developer.themoviedb.org/docs/rate-limiting). Half that, so other apps at the same address
   * have room too; a list of a few hundred titles without posters still fills in seconds.
   */
  private pace = new Pace(TMDB_PER_SECOND)
  /** A key TMDB refused: not tried again for a while (asking over and over with a bad key is what gets one blocked) */
  private badKey: { key: string, until: number } | null = null
  private get badKeySays () {
    return this.app.settings.tmdbKey.trim()
      ? 'TMDB rejected the API key'
      : 'TMDB no longer accepts the key broadcastr came with. Add one of your own, or look for a newer version.'
  }
  private failures = 0

  async tmdb<T> (path: string, params: Record<string, string> = {}): Promise<T> {
    const key = tmdbKey(this.app.settings)
    if (this.badKey && this.badKey.key === key && Date.now() < this.badKey.until) throw new Error(this.badKeySays)
    const q = new URLSearchParams(params)
    const headers: Record<string, string> = { accept: 'application/json' }
    // v4 "API Read Access Token" (a long JWT) goes in a header; the short v3 key in the URL
    if (key.length > 40) headers.authorization = 'Bearer ' + key
    else q.set('api_key', key)
    // (the address as it is now, with the key that is for it: by the time its turn comes, both may be others)
    const url = `${this.api}${path}?${q}`
    const ask = async () => {
      await this.pace.turn()
      this.stats.requests++
      return upstream(url, { headers, userAgent: 'broadcastr' })
    }
    let res: Response
    try {
      res = await ask()
      if (res.status === 429) {
        // Too many requests: everyone waits as long as TMDB asks (longer each time in a row), then one retry
        this.stats.refused++
        this.pace.refused(Number(res.headers.get('retry-after')))
        res.body?.cancel().catch(() => undefined)
        res = await ask()
        if (res.status === 429) { this.stats.refused++; this.pace.refused(Number(res.headers.get('retry-after'))) }
      }
    } catch (e) {
      // TMDB can't be reached: after a few in a row, stop asking for a minute rather than keep knocking
      if (++this.failures >= 5) { this.failures = 0; this.pace.pause(60_000) }
      throw e
    }
    if (res.status === 401) {
      res.body?.cancel().catch(() => undefined)
      this.badKey = { key, until: Date.now() + 10 * 60_000 }
      throw new Error(this.badKeySays)
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => undefined)
      if (res.status >= 500 && ++this.failures >= 5) { this.failures = 0; this.pace.pause(60_000) }
      const said = `TMDB HTTP ${res.status}`
      throw res.status === 404 ? new NotThere(said) : new Error(said)
    }
    this.failures = 0
    this.pace.ok()
    return res.json() as Promise<T>
  }

  private once<T> (key: string, fn: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key)
    if (running) return running as Promise<T>
    const p = fn().finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  art (id: string): Art | undefined { return this.db.docs<Art>('art').get(id) }
  private putArt (a: Art) {
    const before = this.db.get<{ t: number | null }>(
      "SELECT json_extract(data, '$.tmdbId') AS t FROM art WHERE id = ?",
      a.id
    )?.t
      ?? undefined
    this.db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', a.id, JSON.stringify(a))
    // A match decides what the lists show: a title from your own folders shows it (title and poster),
    // and copies matched to the same film are one card. Tell the lists, every few seconds at most.
    // (one of a provider's shows nothing of its match: only a copy under another name may join it, which can wait.
    // Told at once, every film whose page was opened had every list and every index of titles made again.)
    const own = a.id.startsWith('lib:')
    if (own || before !== (a.manual === 'none' ? undefined : a.tmdbId)) this.tellMatches(own ? 2500 : 5 * 60_000)
  }
  private libArtTimer: { at: number, timer: ReturnType<typeof setTimeout> } | undefined
  private tellMatches (after: number) {
    const at = Date.now() + after
    if (this.libArtTimer && this.libArtTimer.at <= at) return
    clearTimeout(this.libArtTimer?.timer)
    const timer = setTimeout(() => { this.libArtTimer = undefined; this.app.changed(['matches']) }, after)
    timer.unref?.()
    this.libArtTimer = { at, timer }
  }

  /** Keeps a title's age rating with its artwork, so kids profiles can be filtered without asking TMDB */
  private rememberCert (id: string, cert: string | undefined) {
    if (!cert) return
    const a = this.art(id) ?? { id }
    if (a.cert === cert) return
    this.putArt({ ...a, cert })
    this.app.changed(['art'])
  }

  // ---------------------------------------------------------------- lookups

  private async providerMovie (movie: Movie, cur: Art): Promise<Art> {
    const src = this.app.source(movie.sourceId)
    if (src?.type !== 'xtream' || movie.streamId === undefined) return { ...cur, provider: Date.now() }
    try {
      const res: any = await xtreamFor(src).vodInfo(movie.streamId)
      return { ...merge(cur, fromXtreamInfo(res?.info)), provider: Date.now() }
    } catch {
      return { ...cur, provider: Date.now() - 6 * DAY } // retry in a day
    }
  }

  private async tmdbLookup (
    kind: 'movie' | 'series',
    name: string,
    year: string | undefined,
    knownId?: number,
    /** It was chosen by hand: that one or none */
    chosen = false
  ): Promise<Partial<Art> | null> {
    const type = kind === 'movie' ? 'movie' : 'tv'
    let hit: any = null
    if (knownId) {
      try { hit = await this.tmdb<any>(`/${type}/${knownId}`) } catch (e) {
        // (out of reach just now, it is asked again another time: its name may find another film)
        if (!(e instanceof NotThere)) throw e
        if (chosen) return null
      }
    }
    if (!hit) {
      const { queries, year: y } = titleQueries(name)
      const yr = year || y
      // The same show often appears several times (groups, providers, qualities): one search for all of them
      // ("search" were those of before a year in a title was told from the year it was made)
      const searchKey = `search2:${type}:${normTitle(queries[0] ?? name)}:${yr ?? ''}`
      const known = this.cacheGet<{ at: number, hit: any }>(searchKey)
      if (known && Date.now() - known.at < (known.hit ? 60 : 14) * DAY) {
        return known.hit ? artFromTmdb(known.hit, this.img) : null
      }
      // Two devices looking at the same list, or two copies of a title on one screen, ask at the
      // same moment: they share one search instead of each making their own
      hit = await this.once('lookup:' + searchKey, async () => {
        const hit = await this.searchTitle(kind, name, queries, yr, y)
        // Only what's needed to rebuild the artwork, not the whole search response
        this.cachePut(searchKey, {
          at: Date.now(),
          hit: hit
            ? {
              id: hit.id,
              title: hit.title,
              name: hit.name,
              poster_path: hit.poster_path,
              backdrop_path: hit.backdrop_path,
              overview: hit.overview,
              release_date: hit.release_date,
              first_air_date: hit.first_air_date,
              vote_average: hit.vote_average,
              genre_ids: hit.genre_ids,
            }
            : null,
        })
        return hit
      })
    }
    return hit ? artFromTmdb(hit, this.img) : null
  }

  /**
   * Searches TMDB for a title: each cleaned-up spelling, with the year first and then without. Prefers an exact
   * title match. A film of another year isn't it, whatever it is called; but the year may be part of the title
   * ("Wonder Woman 1984"). `inName`: the year the name ends with.
   */
  private async searchTitle (
    kind: 'movie' | 'series',
    name: string,
    queries: string[],
    year: string | undefined,
    inName: string | undefined
  ): Promise<any> {
    const type = kind === 'movie' ? 'movie' : 'tv'
    const ask = async (params: Record<string, string>) =>
      (await this.tmdb<{ results?: any[] }>(`/search/${type}`, { include_adult: 'false', ...params })).results ?? []
    const called = (r: any, ...titles: string[]) => [r.title ?? r.name, r.original_title ?? r.original_name]
      .some((t) => t && titles.some((x) => normTitle(x) === normTitle(t)))
    const from = (r: any) => Number(String(r.release_date ?? r.first_air_date ?? '').slice(0, 4))
    // (a show may have the year of one of its later seasons)
    const fits = (r: any) => !year || !from(r)
      || (kind === 'movie' ? Math.abs(from(r) - Number(year)) <= 1 : from(r) <= Number(year) + 1)
    let whole = year && queries[0] ? `${queries[0]} ${inName ?? year}` : ''
    const byWhole = async () => {
      const query = whole
      whole = ''
      return query ? (await ask({ query })).find((r) => called(r, query)) : undefined
    }
    for (const query of queries) {
      for (const withYear of year ? [true, false] : [false]) {
        const results = await ask({
          query, ...(withYear ? { [kind === 'movie' ? 'year' : 'first_air_date_year']: year! } : {}),
        })
        if (!results.length) continue
        const near = withYear ? results : results.filter(fits)
        const hit = near.find((r) => called(r, queries[0], query)) ?? await byWhole() ?? near[0]
        if (hit) return hit
      }
    }
    const hit = await byWhole()
    if (hit) return hit
    this.noteMiss(kind, name, queries)
    return null
  }

  private async withTmdb (kind: 'movie' | 'series', item: Movie | Series, cur: Art, urgent = false): Promise<Art> {
    if (cur.manual === 'none') return cur // "no match" was chosen by hand
    if (cur.tmdb && Date.now() - cur.tmdb < (cur.tmdbMiss ? 14 : 60) * DAY) return cur
    // The same title in your library already has its metadata: use that, no TMDB request
    if (!isOwnSource(item.sourceId)) {
      const lib = this.libraryMatch(kind, item.name, item.year)
      if (lib?.tmdbId) {
        return {
          ...merge(cur, {
            tmdbId: lib.tmdbId,
            title: lib.title,
            poster: lib.poster,
            backdrop: lib.backdrop,
            plot: lib.plot,
            rating: lib.rating,
            year: lib.year,
            genre: lib.genre,
            runtime: lib.runtime,
          }),
          // (as old as what it is a copy of)
          tmdb: lib.tmdb ?? Date.now(),
          tmdbMiss: false,
        }
      }
    }
    if (!this.on) return cur
    try {
      const found = await this.slot(() => this.tmdbLookup(
        kind, item.name, item.year, cur.tmdbId, cur.manual !== undefined
      ), urgent)
      if (found) this.stats.found++; else this.stats.missed++
      // (the number it had was nothing: the one it was found under takes its place)
      const base = found?.tmdbId && found.tmdbId !== cur.tmdbId ? { ...cur, tmdbId: undefined } : cur
      return found
        ? { ...merge(base, found), tmdb: Date.now(), tmdbMiss: false }
        : { ...cur, tmdb: Date.now(), tmdbMiss: true }
    } catch (e) {
      this.stats.errors++
      this.stats.lastError = e instanceof Error ? e.message : String(e)
      return cur
    }
  }

  /** Full details for a detail page: provider / library info, then TMDB gaps. Cached. */
  enrich (kind: 'movie' | 'series', item: Movie | Series): Promise<Art> {
    return this.once(`enrich:${item.id}:${this.on}`, async () => {
      let art: Art = this.art(item.id) ?? { id: item.id }
      const before = JSON.stringify(art)
      if (kind === 'movie' && (!art.provider || Date.now() - art.provider > 7 * DAY)) {
        art = await this.providerMovie(item as Movie, art)
      }
      // Library items: what the scanner found (plot/backdrop from .nfo and fanart files)
      const lib = item as Movie & { plot?: string, backdrop?: string }
      if (lib.plot || lib.backdrop) art = merge(art, { plot: lib.plot, backdrop: lib.backdrop })
      if (!art.backdrop || !art.plot || !item.poster) art = await this.withTmdb(kind, item, art, true)
      const latest = this.art(item.id)
      if (latest) art = merge(art, latest)
      if (JSON.stringify(art) !== before) this.putArt(art)
      return art
    })
  }

  /** TMDB posters for grid cards whose provider poster is missing or weak (batch). */
  async posters (kind: 'movie' | 'series', ids: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    await Promise.all(ids.slice(0, 80).map(async (id) => {
      const item = kind === 'movie' ? this.queries.movie(id) : this.queries.series(id)
      if (!item) return
      let art: Art = this.art(id) ?? { id }
      if (!art.poster || art.poster === item.poster) {
        if (!this.on) return
        const before = JSON.stringify(art)
        art = await this.withTmdb(kind, item, art)
        if (JSON.stringify(art) !== before) this.putArt(art)
      }
      if (art.poster && art.poster !== item.poster) out[id] = art.poster
    }))
    return out
  }

  /**
   * Full TMDB details. Cached by TMDB id, so every copy of a title (your library, each playlist,
   * each quality) shares one lookup. Library titles keep theirs; others refresh after 30 days.
   */
  details (kind: 'movie' | 'series', item: Movie | Series, region = 'US'): Promise<Details | null> {
    return this.once('details:' + item.id, async () => {
      const art = this.on ? await this.enrich(kind, item) : this.art(item.id)
      const type = kind === 'movie' ? 'movie' : 'tv'
      const key = art?.tmdbId ? `details:${type}:${art.tmdbId}` : item.id
      const cached = this.cacheGet<Details>(key) ?? this.cacheGet<Details>(item.id)
      const maxAge = (isOwnSource(item.sourceId) ? 120 : 30) * DAY
      if (cached && (Date.now() - cached.at < maxAge || !this.on)) {
        this.rememberCert(item.id, cached.certification)
        return { ...cached, id: item.id }
      }
      if (!this.on || !art?.tmdbId) return cached ? { ...cached, id: item.id } : null
      try {
        const d = await this.fetchDetails(item.id, kind, art.tmdbId, region)
        this.rememberCert(item.id, d.certification)
        return d
      } catch { return cached ? { ...cached, id: item.id } : null }
    })
  }

  private async fetchDetails (id: string, kind: 'movie' | 'series', tmdbId: number, region: string) {
    const type = kind === 'movie' ? 'movie' : 'tv'
    const append = kind === 'movie'
      ? 'credits,videos,reviews,release_dates,recommendations,images,external_ids'
      : 'aggregate_credits,videos,reviews,content_ratings,recommendations,images,external_ids'
    const raw = await this.slot(
      () => this.tmdb<any>(`/${type}/${tmdbId}`, { // eslint-disable-line @typescript-eslint/no-explicit-any
        append_to_response: append,
        include_image_language: 'en,null',
      }),
      true
    )
    const d = parseDetails(id, kind, raw, this.img, region)
    this.cachePut(`details:${type}:${tmdbId}`, d)
    return d
  }

  /**
   * The details of a title TMDB has, whether or not it is among the movies and series here (a programme on TV).
   * They are the ones a copy of it here has, kept in the same place.
   */
  byTmdb (kind: 'movie' | 'series', tmdbId: number, region = 'US'): Promise<Details | null> {
    const key = `details:${kind === 'movie' ? 'movie' : 'tv'}:${tmdbId}`
    return this.once(key, async () => {
      const cached = this.cacheGet<Details>(key)
      if (cached && (Date.now() - cached.at < 30 * DAY || !this.on)) return cached
      if (!this.on) return null
      try {
        return await this.fetchDetails(`tmdb:${kind}:${tmdbId}`, kind, tmdbId, region)
      } catch { return cached ?? null }
    })
  }

  /** One search of TMDB for somebody who is looking at the answer: before the posters fetched in the background */
  ask<T> (path: string, params: Record<string, string>): Promise<T> {
    return this.slot(() => this.tmdb<T>(path, params), true)
  }

  /** Library items that already have TMDB data, by normalised title (and year): reused for playlist copies */
  private libIndex: { v: string, map: Map<string, Art> } | null = null
  private libraryMatch (kind: 'movie' | 'series', name: string, year?: string): Art | undefined {
    const v = this.app.v('movies', 'series', 'art')
    if (!this.libIndex || this.libIndex.v !== v) {
      const map = new Map<string, Art>()
      const table = (k: string) => (k === 'movie' ? 'movies' : 'series')
      for (const k of ['movie', 'series'] as const) {
        for (const r of this.db.all<{ id: string, name: string, year: string | null }>(
          `SELECT id, name, year FROM ${table(k)} WHERE source_id LIKE 'lib:%' OR source_id LIKE 'srv:%'`
        )) {
          const a = this.art(r.id)
          if (!a?.tmdbId) continue
          const { title, year: y } = cleanTitle(r.name)
          const t = normTitle(title)
          map.set(`${k}|${t}|${r.year ?? y ?? ''}`, a)
          if (!map.has(`${k}|${t}|`)) map.set(`${k}|${t}|`, a)
        }
      }
      this.libIndex = { v, map }
    }
    const { title, year: y } = cleanTitle(name)
    const t = normTitle(title)
    const yr = year || y
    return this.libIndex.map.get(`${kind}|${t}|${yr ?? ''}`)
      ?? (yr ? undefined : this.libIndex.map.get(`${kind}|${t}|`))
  }

  /**
   * Plex-style agent for your own media: after a scan, fetch each title's details, seasons and
   * artwork once, and keep the images on disk. Runs in the background, a few at a time.
   */
  private agentQueue: { kind: 'movie' | 'series', id: string }[] = []
  private agentRunning = false
  /** `only`: just these titles (the ones a scan found new or changed) */
  queueLibrary (sourceId: string, only?: Set<string>) {
    const wanted = (id: string) => !only || only.has(id)
    for (const r of this.db.all<{ id: string }>('SELECT id FROM movies WHERE source_id = ?', sourceId)) {
      if (wanted(r.id)) this.agentQueue.push({ kind: 'movie', id: r.id })
    }
    for (const r of this.db.all<{ id: string }>('SELECT id FROM series WHERE source_id = ?', sourceId)) {
      if (wanted(r.id)) this.agentQueue.push({ kind: 'series', id: r.id })
    }
    void this.runAgent()
  }
  /** Set by the server: downloads an image to the permanent artwork folder */
  pin: (url: string | undefined) => Promise<void> = async () => undefined

  private async runAgent () {
    if (this.agentRunning) return
    this.agentRunning = true
    let done = 0
    try {
      while (this.agentQueue.length) {
        const job = this.agentQueue.shift()!
        const item = job.kind === 'movie' ? this.queries.movie(job.id) : this.queries.series(job.id)
        if (!item) continue
        try {
          const art = this.on ? await this.enrich(job.kind, item) : this.art(item.id)
          if (this.on && art?.tmdbId) {
            const d = await this.details(job.kind, item)
            if (job.kind === 'series') {
              const seasons = this.db.all<{ season: number }>(
                'SELECT DISTINCT season FROM episodes WHERE series_key = ?',
                item.id
              ).map((r) => r.season)
              for (const n of seasons) {
                const eps = await this.seasonInfo(item.id, art.tmdbId, n)
                for (const e of Object.values(eps)) await this.pin(e.still)
              }
            }
            await this.pin(d?.backdrops?.[0])
          }
          await this.pin(art?.poster)
          await this.pin(art?.backdrop)
        } catch { /* next */ }
        if (++done % 25 === 0) this.app.changed(['art'])
      }
    } finally {
      this.agentRunning = false
      if (done) this.app.changed(['art'])
    }
  }

  async seasonInfo (seriesId: string, tmdbId: number, season: number): Promise<Record<number, EpisodeInfo>> {
    const key = `season:${tmdbId}:${season}`
    const cached = this.cacheGet<{ at: number, eps: Record<number, EpisodeInfo> }>(key)
      ?? this.cacheGet<{ at: number, eps: Record<number, EpisodeInfo> }>(`${seriesId}#s${season}`)
    if (cached && Date.now() - cached.at < (isOwnSource(seriesId) ? 90 : 14) * DAY) return cached.eps
    if (!this.on) return cached?.eps ?? {}
    try {
      const eps = parseSeason(
        await this.slot(() => this.tmdb<{ episodes?: any[] }>(`/tv/${tmdbId}/season/${season}`), true),
        this.img
      )
      this.cachePut(key, { at: Date.now(), eps })
      return eps
    } catch { return cached?.eps ?? {} }
  }

  async person (id: number): Promise<Person | null> {
    const key = `person:${id}`
    const cached = this.cacheGet<Person & { at: number }>(key)
    if (cached && Date.now() - cached.at < 14 * DAY) return cached
    if (!this.on) return cached ?? null
    try {
      const p = parsePerson(
        id,
        await this.slot(() => this.tmdb<any>(`/person/${id}`, { append_to_response: 'combined_credits,external_ids' })),
        this.img
      )
      this.cachePut(key, { ...p, at: Date.now() })
      return p
    } catch { return cached ?? null }
  }

  /** Synchronous: what's already known about a season (never fetches) */
  cachedSeason (tmdbId: number, season: number): Record<number, EpisodeInfo> | undefined {
    return this.cacheGet<{ eps: Record<number, EpisodeInfo> }>(`season:${tmdbId}:${season}`)?.eps
  }

  /** Something of TMDB's that was kept, and keeping it (the `tmdb` table) */
  cacheGet<T> (id: string): T | undefined {
    const r = this.db.get<{ data: string }>('SELECT data FROM tmdb WHERE id = ?', id)
    return r ? JSON.parse(r.data) as T : undefined
  }
  cachePut (id: string, v: unknown) {
    this.db.run('INSERT OR REPLACE INTO tmdb (id, data, fetched) VALUES (?, ?, ?)', id, JSON.stringify(v), Date.now())
  }

  // ---------------------------------------------------------------- fixing a match by hand (your own folders)

  /** TMDB search for the "Fix match" dialog */
  async search (kind: 'movie' | 'series', q: string, year?: string) {
    if (!this.on) throw new Error('Turn on TMDB in Settings → Posters & details first.')
    const type = kind === 'movie' ? 'movie' : 'tv'
    const params: Record<string, string> = { query: q, include_adult: 'false' }
    if (year) params[kind === 'movie' ? 'year' : 'first_air_date_year'] = year
    const res = await this.slot(
      () => this.tmdb<{ results?: any[] }>(`/search/${type}`, params),
      true
    ) // eslint-disable-line @typescript-eslint/no-explicit-any
    return (res.results ?? []).slice(0, 20).map((r) => ({
      tmdbId: r.id as number,
      title: (r.title ?? r.name ?? '') as string,
      original: (r.original_title ?? r.original_name ?? '') as string,
      year: ((r.release_date ?? r.first_air_date ?? '') as string).slice(0, 4),
      poster: r.poster_path ? this.img(r.poster_path, 'w185') : undefined,
      overview: ((r.overview ?? '') as string).slice(0, 220),
    }))
  }

  /**
   * Point a title at a TMDB entry (or at none): its details are fetched again from scratch. `alone`: it is a
   * title of its own from now on, apart from the copies it was listed with (two films that have one name).
   */
  setMatch (kind: 'movie' | 'series', item: Movie | Series, tmdbId: number | null, alone = false): Promise<Art> {
    const fresh: Art = tmdbId
      ? { id: item.id, tmdbId, manual: tmdbId }
      : { id: item.id, manual: 'none', tmdb: Date.now(), tmdbMiss: true }
    if (alone) fresh.alone = true
    return this.matchAnew(kind, item, fresh)
  }

  /** Forgets what was chosen by hand: it is matched by its name again, and is one title with the copies of that name */
  matchByName (kind: 'movie' | 'series', item: Movie | Series): Promise<Art> {
    return this.matchAnew(kind, item, { id: item.id })
  }

  private async matchAnew (kind: 'movie' | 'series', item: Movie | Series, fresh: Art): Promise<Art> {
    this.putArt(fresh)
    this.db.run('DELETE FROM tmdb WHERE id = ?', item.id)
    this.inflight.delete(`enrich:${item.id}:${this.on}`)
    this.inflight.delete('details:' + item.id)
    const art = fresh.manual !== 'none' && this.on ? await this.enrich(kind, item) : fresh
    // straight away (not batched like background matching): the lists show it the moment you go back
    clearTimeout(this.libArtTimer?.timer); this.libArtTimer = undefined
    this.app.changed(['art', 'matches'])
    return art
  }

  /**
   * Lets go of what TMDB said too long ago; it is asked for again when somebody looks. Which film a title is stays,
   * as that may have been chosen by hand (and a title of its own is still one), and so does its age rating: without
   * it, a kids profile would see the title. How many there were.
   */
  forgetOld (now = Date.now()): number {
    const before = now - KEEP
    const old = this.db.all<{ data: string }>(
      `SELECT data FROM art WHERE json_extract(data, '$.tmdb') < ? AND NOT coalesce(json_extract(data, '$.tmdbMiss'), 0)`,
      before
    )
    this.db.tx(() => {
      for (const r of old) {
        const { id, tmdbId, manual, alone, cert } = JSON.parse(r.data) as Art
        const stays = JSON.stringify({ id, tmdbId, manual, alone, cert })
        this.db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', id, stays)
      }
      this.db.run('DELETE FROM tmdb WHERE fetched < ?', before)
    })
    if (old.length) this.app.changed(['art', 'matches'])
    if (this.app.settings && this.on) this.doubtYears()
    return old.length
  }

  /**
   * Once: a film that was given a film of another year is looked up anew. The year a name ends with was always taken
   * for the year it was made, and "Wonder Woman 1984" had the picture of the one from 2017, for good.
   */
  private doubtYears () {
    if (this.db.kvGet<boolean>('yearsDoubted')) return
    const wrong: { id: string, cert?: string }[] = []
    for (const r of this.db.stmt(
      `SELECT m.id AS id, m.name AS name, m.year AS year, json_extract(a.data, '$.year') AS got,
        json_extract(a.data, '$.title') AS title, json_extract(a.data, '$.cert') AS cert
      FROM movies m JOIN art a ON a.id = m.id
      WHERE json_extract(a.data, '$.tmdbId') IS NOT NULL AND json_extract(a.data, '$.manual') IS NULL`
    ).iterate() as Iterable<{
      id: string, name: string, year: string | null, got: string | null, title: string | null, cert: string | null
    }>) {
      const ends = /\s((?:19|20)\d{2})\s*$/.exec(displayTitle(r.name).replace(/[()]/g, ' '))?.[1]
      const year = ends ?? r.year
      if (!year || !r.got || (r.title ?? '').includes(year) || Math.abs(Number(r.got) - Number(year)) <= 1) continue
      wrong.push({ id: r.id, ...(r.cert ? { cert: r.cert } : {}) })
    }
    this.db.tx(() => {
      for (const a of wrong) this.db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', a.id, JSON.stringify(a))
      this.db.kvSet('yearsDoubted', true)
    })
    if (wrong.length) this.app.changed(['art', 'matches'])
  }

  clearCache () {
    this.db.run('DELETE FROM tmdb')
    for (const a of this.db.docs<Art>('art').all()) {
      delete a.tmdb
      delete a.tmdbMiss
      this.putArt(a)
    }
    this.stats.found = this.stats.missed = this.stats.errors = 0
    this.stats.lastError = ''
  }

  // ---------------------------------------------------------------- TMDB titles → your library

  private lib: { v: string, map: Map<string, { id: string, kind: 'movie' | 'series', year?: string }[]> } | null = null
  /** Every title there is here, by what TMDB calls it and by the match it has */
  titles (enabled: Set<string>) {
    const v = this.titlesKey(enabled)
    if (!this.lib || this.lib.v !== v) atOnce(this.readTitles(enabled, v))
    return this.lib!.map
  }
  private titlesKey = (enabled: Set<string>) => this.app.v('movies', 'series', 'matches') + '|' + [...enabled].join()
  private reading?: { v: string, run: Promise<void> }
  /** The same a little at a time: awaited before anything asks for them, as it is a second's work for a big library */
  async titlesFirst (enabled: Set<string>): Promise<void> {
    // (there may be more of them by the time they are read)
    for (let i = 0; i < 5; i++) {
      const v = this.titlesKey(enabled)
      if (this.lib?.v === v) return
      if (this.reading?.v !== v) {
        const mine = { v, run: paced(this.readTitles(enabled, v)).finally(() => {
          if (this.reading === mine) this.reading = undefined
        }) }
        this.reading = mine
      }
      await this.reading!.run
    }
  }
  private * readTitles (enabled: Set<string>, v: string): Generator<undefined, void> {
    {
      const m = new Map<string, { id: string, kind: 'movie' | 'series', year?: string }[]>()
      const known = new Map<string, 'movie' | 'series'>()
      // (matched by hand, it is that film whatever it is called: its name finds it for no other)
      const byHand = new Set(this.db.all<{ id: string }>(
        "SELECT id FROM art WHERE json_type(data, '$.manual') = 'integer' OR json_extract(data, '$.alone')"
      ).map((r) => r.id))
      const add = (id: string, kind: 'movie' | 'series', name: string, year?: string) => {
        known.set(id, kind)
        if (byHand.has(id)) return
        const { title, year: y } = cleanTitle(name)
        const k = kind + ':' + normTitle(title)
        const e = { id, kind, year: year || y }
        const l = m.get(k); if (l) l.push(e); else m.set(k, [e])
      }
      for (const [table, kind] of [['movies', 'movie'], ['series', 'series']] as const) {
        const st = this.db.stmt(`SELECT rowid AS at, id, name, year, source_id FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 500`)
        for (let last = 0; ;) {
          const rows = st.all(last) as any[]
          if (this.titlesKey(enabled) !== v) return
          for (const r of rows) if (enabled.has(r.source_id)) add(r.id, kind, r.name, r.year ?? undefined)
          yield
          if (rows.length < 500) break
          last = Number(rows[rows.length - 1].at)
        }
      }
      // (a film and a show may have the same number there, and there may be several copies of either)
      for (const a of this.db.stmt("SELECT id, json_extract(data, '$.tmdbId') tmdb FROM art").iterate() as Iterable<{
        id: string, tmdb: number | null
      }>) {
        const kind = a.tmdb ? known.get(a.id) : undefined
        if (!kind) continue
        const k = `tmdb:${a.tmdb}`
        const l = m.get(k); if (l) l.push({ id: a.id, kind }); else m.set(k, [{ id: a.id, kind }])
      }
      this.lib = { v, map: m }
    }
  }

  /** `viewer`: who asks. What a kids profile isn't shown in a list isn't offered to it here either. */
  inLibrary (recs: Rec[], enabled: Set<string>, viewer: Viewer): Record<number, string> {
    const map = this.titles(enabled)
    const out: Record<number, string> = {}
    const theirs = (e: { id: string, kind: 'movie' | 'series' }) => {
      if (!viewer.kids) return true
      const x = e.kind === 'movie' ? this.queries.movie(e.id) : this.queries.series(e.id)
      return !!x && this.queries.kidsOk(viewer, x)
    }
    for (const r of recs) {
      const byId = map.get(`tmdb:${r.tmdbId}`)?.find((e) => e.kind === r.kind && theirs(e))
      if (byId) { out[r.tmdbId] = byId.id; continue }
      const list = map.get(r.kind + ':' + normTitle(r.title))
      const hit = list?.find((e) =>
        (!r.year || !e.year || Math.abs(Number(e.year) - Number(r.year)) <= 1) && theirs(e))
      if (hit) out[r.tmdbId] = hit.id
    }
    return out
  }
}

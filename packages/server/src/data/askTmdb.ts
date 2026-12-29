// Asking TMDB: with which key, how fast, how many at a time, and when to leave it alone for a while.

import { tmdbImg, type ImgFn } from '@broadcastr/core/lib/tmdb'
import { upstream } from '../net/fetch'
import { Pace } from '../net/pace'
import { tmdbKey } from './tmdbKey'
import type { Meta } from './meta'

const TMDB_PER_SECOND = 20

/** TMDB has nothing at that number */
export class NotThere extends Error {}

export class AskTmdb {
  constructor (private readonly meta: Meta) {}

  private active = 0
  private waiting: (() => void)[] = []
  /** An address of one's own for TMDB, if the settings have one */
  private get own () { return this.meta.app.settings.tmdbApi.replace(/\/+$/, '') }
  private get api () { return (this.own || 'https://api.themoviedb.org') + '/3' }
  get img (): ImgFn { return tmdbImg(this.meta.app.settings.tmdbApi ? this.own + '/t/p' : undefined) }

  /** A small queue so a screen full of missing posters doesn't fire 60 requests at once */
  async slot<T> (fn: () => Promise<T>, urgent = false): Promise<T> {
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
    return this.meta.app.settings.tmdbKey.trim()
      ? 'TMDB rejected the API key'
      : 'TMDB no longer accepts the key broadcastr came with. Add one of your own, or look for a newer version.'
  }
  private failures = 0

  async get<T> (path: string, params: Record<string, string> = {}): Promise<T> {
    const key = tmdbKey(this.meta.app.settings)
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
      this.meta.stats.requests++
      return upstream(url, { headers, userAgent: 'broadcastr' })
    }
    let res: Response
    try {
      res = await ask()
      if (res.status === 429) {
        // Too many requests: everyone waits as long as TMDB asks (longer each time in a row), then one retry
        this.meta.stats.refused++
        this.pace.refused(Number(res.headers.get('retry-after')))
        res.body?.cancel().catch(() => undefined)
        res = await ask()
        if (res.status === 429) { this.meta.stats.refused++; this.pace.refused(Number(res.headers.get('retry-after'))) }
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
}

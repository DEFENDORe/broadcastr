// What is popular and new, of what there is here: TMDB's lists of the week, matched to the titles the sources and
// libraries have. It is the "Recommended" group of Movies and Series.

import { normTitle, type Rec } from '@broadcastr/core/lib/tmdb'
import type { App } from '../app'
import type { Meta } from './meta'

/** How long TMDB's lists are good for, and how long it is left alone when it can't be reached */
const KEPT = 24 * 3600_000
const AGAIN = 10 * 60_000

export class Picks {
  constructor (private app: App, private meta: Meta) {}

  private asking = new Set<string>()
  private failed = new Map<string, number>()

  private async ask (kind: 'movie' | 'series') {
    const type = kind === 'movie' ? 'movie' : 'tv'
    // What many are watching this week, then what is new, then what stays popular
    const fresh = kind === 'movie' ? '/movie/now_playing' : '/tv/on_the_air'
    const lists = [`/trending/${type}/week`, fresh, `/${type}/popular`]
    const recs: Rec[] = []
    const seen = new Set<number>()
    for (const path of lists) {
      for (const page of ['1', '2']) {
        const r = await this.meta.tmdb<{ results?: Record<string, unknown>[] }>(path, { page })
        for (const x of r.results ?? []) {
          const id = Number(x?.id)
          const title = String(x?.title ?? x?.name ?? '')
          if (!id || !title || seen.has(id) || x.adult) continue
          seen.add(id)
          const year = String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)
          recs.push({ tmdbId: id, kind, title, ...(year ? { year } : {}) })
        }
      }
    }
    this.meta.cachePut('picks:' + kind, { at: Date.now(), recs })
    this.app.changed(['picks'])
  }

  /**
   * TMDB's lists, asked for once a day and kept, so that nothing ever waits for them: what was kept is used
   * meanwhile, and the lists hear when there is more (`picks`).
   */
  private lists (kind: 'movie' | 'series'): Rec[] {
    if (!this.meta.on) return []
    const kept = this.meta.cacheGet<{ at: number, recs: Rec[] }>('picks:' + kind)
    const stale = !kept || Date.now() - kept.at > KEPT
    // (TMDB that can't be reached is left alone for a while, not asked with every list)
    if (stale && !this.asking.has(kind) && Date.now() - (this.failed.get(kind) ?? 0) > AGAIN) {
      this.asking.add(kind)
      this.ask(kind).catch((e) => {
        this.failed.set(kind, Date.now())
        // (said once each time it is tried: without it, a Recommended group that isn't there has no reason)
        this.app.log('warn', `TMDB's lists of what is popular didn't come (${(e as Error).message}): asked again in 10 minutes`)
      }).finally(() => this.asking.delete(kind))
    }
    return kept?.recs ?? []
  }

  /** Those of which there is a copy here: for each such title every copy of it, the most watched title first */
  here (kind: 'movie' | 'series', enabled: Set<string>): string[][] {
    const recs = this.lists(kind)
    if (!recs.length) return []
    const titles = this.meta.titles(enabled)
    const out: string[][] = []
    for (const r of recs) {
      const ids = new Set<string>()
      for (const e of titles.get(`tmdb:${r.tmdbId}`) ?? []) if (e.kind === r.kind) ids.add(e.id)
      for (const e of titles.get(r.kind + ':' + normTitle(r.title)) ?? []) {
        if (!r.year || !e.year || Math.abs(Number(e.year) - Number(r.year)) <= 1) ids.add(e.id)
      }
      if (ids.size) out.push([...ids])
    }
    return out
  }
}

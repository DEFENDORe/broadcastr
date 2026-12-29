// What is popular and new, of what there is here: TMDB's lists of the week and of each genre, matched to the
// titles the sources and libraries have. Together the first three are the "Recommended" group of Movies and
// Series; each by itself is a row of Discover there (core/src/lib/discover.ts), and a genre is a group too.

import { GENRES, LISTS, SERVICES, listPath } from '@broadcastr/core/lib/discover'
import { normTitle, type Rec } from '@broadcastr/core/lib/tmdb'
import type { App } from '../app'
import type { Meta } from './meta'

/** How long TMDB's lists are good for, and how long it is left alone when it can't be reached */
const KEPT = 24 * 3600_000
const AGAIN = 10 * 60_000
/** Pages of 20 asked for of each list: of a genre more, as fewer of its titles are had here */
const PAGES = 2
/** … which is how many TMDB has on a page */
const PAGE = 20
const GENRE_PAGES = 3
/** The lists that are "Recommended" together */
const RECOMMENDED = ['trending', 'fresh', 'popular']

type Kind = 'movie' | 'series'

/** The country this server is in, as its system says: whose streaming services the rows are of */
function region (): string {
  try {
    const r = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).maximize().region
    return r && /^[A-Z]{2}$/.test(r) ? r : 'US'
  } catch { return 'US' }
}
interface Kept { at: number, lists: Record<string, Rec[]> }

export class Picks {
  constructor (private app: App, private meta: Meta) {}

  private asking = new Set<string>()
  private failed = new Map<string, number>()

  private async ask (kind: Kind) {
    const lists: Record<string, Rec[]> = {}
    const before = this.meta.cacheGet<Partial<Kept>>('picks:' + kind)?.lists
    const names = [...LISTS, ...SERVICES.map(([id]) => `on:${id}`), ...GENRES[kind].map(([id]) => `genre:${id}`)]
    for (const name of names) {
      const { path, params } = listPath(kind, name, region())
      const recs: Rec[] = []
      const seen = new Set<number>()
      for (let page = 1; page <= (name.startsWith('genre:') ? GENRE_PAGES : PAGES); page++) {
        const r = await this.meta.tmdb.get<{ results?: Record<string, unknown>[] }>(
          path, { ...params, page: String(page) }
        )
        for (const x of r.results ?? []) {
          const id = Number(x?.id)
          const title = String(x?.title ?? x?.name ?? '')
          if (!id || !title || seen.has(id) || x.adult) continue
          seen.add(id)
          const year = String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)
          recs.push({ tmdbId: id, kind, title, ...(year ? { year } : {}) })
        }
        // (a page that isn't full is the last there is)
        if ((r.results?.length ?? 0) < PAGE) break
      }
      lists[name] = recs
      // (the first rows are there while the genres are still asked for, which takes a minute: those of yesterday stay)
      if (name === 'popular') this.keep(kind, { ...before, ...lists }, 0)
    }
    this.keep(kind, lists, Date.now())
  }

  private keep (kind: Kind, lists: Record<string, Rec[]>, at: number) {
    this.meta.cachePut('picks:' + kind, { at, lists: { ...lists } } satisfies Kept)
    this.app.changed(['picks'])
  }

  /**
   * TMDB's lists, asked for once a day and kept, so that nothing ever waits for them: what was kept is used
   * meanwhile, and the lists hear when there is more (`picks`).
   */
  private lists (kind: Kind): Record<string, Rec[]> {
    if (!this.meta.on) return {}
    const kept = this.meta.cacheGet<Partial<Kept>>('picks:' + kind)
    // (what an earlier version kept was one list, and is asked for anew)
    const stale = !kept?.lists || Date.now() - (kept.at ?? 0) > KEPT
    // (TMDB that can't be reached is left alone for a while, not asked with every list)
    if (stale && !this.asking.has(kind) && Date.now() - (this.failed.get(kind) ?? 0) > AGAIN) {
      this.asking.add(kind)
      this.ask(kind).catch((e) => {
        this.failed.set(kind, Date.now())
        // (said once each time it is tried: without it, a Recommended group that isn't there has no reason)
        this.app.log('warn', `TMDB's lists of what is popular didn't come (${(e as Error).message}): asked again in 10 minutes`)
      }).finally(() => this.asking.delete(kind))
    }
    return kept?.lists ?? {}
  }

  /** The lists there is anything of, by name */
  names (kind: Kind): string[] {
    return Object.entries(this.lists(kind)).filter(([, recs]) => recs.length).map(([name]) => name)
  }

  /**
   * Those of which there is a copy here: for each such title every copy of it, in TMDB's order. `list`: one of
   * its lists; without, what is recommended, which is the first three in one.
   */
  here (kind: Kind, enabled: Set<string>, list?: string): string[][] {
    const lists = this.lists(kind)
    const recs = list ? lists[list] ?? [] : RECOMMENDED.flatMap((name) => lists[name] ?? [])
    if (!recs.length) return []
    const titles = this.meta.here.titles(enabled)
    const out: string[][] = []
    const had = new Set<number>()
    for (const r of recs) {
      if (had.has(r.tmdbId)) continue
      had.add(r.tmdbId)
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

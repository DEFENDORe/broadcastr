// Home's own rows for a profile, from what it watched: more like the last things it saw to the end of ("Because you
// watched …", which is what TMDB recommends after them, of the titles there are here), and more of the genre it
// watches most. Nothing leaves the server for it but what a title's page asks TMDB anyway: its details, which have
// the recommendations in them, for a few titles and kept.

import { GENRES } from '@broadcastr/core/lib/discover'
import { cleanTitle, normTitle } from '@broadcastr/core/lib/tmdb'
import type { Movie, Series } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Meta } from './meta'
import type { Queries } from './queries'
import type { Viewer } from './viewer'

type Kind = 'movie' | 'series'
export interface ForYouRow { key: string, name: string, kind: Kind, items: (Movie | Series)[] }

/** What was watched longer ago than this says little of what somebody wants now */
const LATELY = 120 * 86400_000
/** Less of a title than this was a look, not a watch (seconds) */
const WATCHED = 15 * 60
/** Titles TMDB is asked about, rows of "Because you watched", and the fewest titles a row is worth showing for */
const ASKED = 6
const BECAUSE = 2
const FEWEST = 4
const MOST = 24

export class ForYou {
  constructor (private app: App, private meta: Meta, private queries: Queries, private enabled: () => string[]) {}

  /** What the profile watched lately, the last first: a film, or a show by any of its episodes */
  private watched (userId: string): { id: string, kind: Kind }[] {
    return this.app.db.all<{ group_id: string, kind: string }>(
      `SELECT group_id, kind, MAX(started) last, SUM(seconds) secs FROM plays
       WHERE user_id = ? AND kind IN ('movie', 'episode') AND started > ?
       GROUP BY group_id, kind HAVING secs >= ? ORDER BY last DESC LIMIT 60`,
      userId, Date.now() - LATELY, WATCHED
    ).map((r) => ({ id: r.group_id, kind: r.kind === 'movie' ? 'movie' : 'series' }))
  }

  async rows (viewer: Viewer): Promise<ForYouRow[]> {
    const watched = this.watched(viewer.id)
    if (!watched.length) return []
    const seen = new Set(watched.map((w) => w.id))
    await this.meta.here.titlesFirst(new Set(this.enabled()))
    const titles = this.meta.here.titles(new Set(this.enabled()))
    const rows: ForYouRow[] = []
    const shown = new Set<string>()
    const add = async (key: string, name: string, kind: Kind, ids: string[]) => {
      const items = (await this.queries.titlesOf(viewer, kind, ids))
        .filter((x) => !seen.has(x.id) && !shown.has(x.id) && !x.versions?.some((v) => seen.has(v.id)))
        .slice(0, MOST)
      if (items.length < FEWEST) return false
      for (const x of items) shown.add(x.id)
      rows.push({ key, name, kind, items })
      return true
    }
    // More like the last things watched: what TMDB recommends after each, of what there is here
    let because = 0
    for (const w of watched.slice(0, ASKED)) {
      if (because >= BECAUSE || !this.meta.on) break
      const art = this.meta.art(w.id)
      if (!art?.tmdbId || art.manual === 'none') continue
      const details = await this.meta.byTmdb(w.kind, art.tmdbId).catch(() => null)
      const ids: string[] = []
      for (const r of details?.recs ?? []) {
        for (const e of titles.get(`tmdb:${r.tmdbId}`) ?? []) if (e.kind === r.kind) ids.push(e.id)
        for (const e of titles.get(r.kind + ':' + normTitle(r.title)) ?? []) {
          if (!r.year || !e.year || Math.abs(Number(e.year) - Number(r.year)) <= 1) ids.push(e.id)
        }
      }
      const item = w.kind === 'movie' ? this.queries.movie(w.id) : this.queries.series(w.id)
      const name = art.title || (item ? cleanTitle(item.name).title : '')
      // (TMDB recommends films after a film and shows after a show)
      const kind = details?.recs[0]?.kind ?? w.kind
      if (name && await add(`because:${w.id}`, `Because you watched ${name}`, kind, [...new Set(ids)])) because++
    }
    // More of the genre watched most, of films and of shows
    for (const kind of ['movie', 'series'] as const) {
      const count = new Map<number, number>()
      for (const w of watched) {
        if (w.kind !== kind) continue
        for (const g of this.meta.art(w.id)?.genres ?? []) count.set(g, (count.get(g) ?? 0) + 1)
      }
      const top = GENRES[kind].map(([id, name]) => ({ id, name, n: count.get(id) ?? 0 }))
        .filter((g) => g.n >= 2).sort((a, b) => b.n - a.n)[0]
      if (!top) continue
      const all = await this.queries.vodFor(viewer, kind, `picks:genre:${top.id}`)
      const ids = all.flatMap((x) => [x.id, ...(x.versions?.map((v) => v.id) ?? [])])
      await add(`genre:${kind}:${top.id}`, `More ${top.name.toLowerCase()} for you`, kind, ids)
    }
    return rows
  }
}

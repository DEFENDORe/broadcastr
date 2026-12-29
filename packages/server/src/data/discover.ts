// Movies and Series as rows to browse: TMDB's lists, the streaming services and the genres, of what there is here. What
// TMDB lists is fetched and matched in picks.ts.

import type { Movie, Series } from '@broadcastr/core/types'
import { GENRES, LISTS, SERVICES, listTitle, type DiscoverRow } from '@broadcastr/core/lib/discover'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { PICKS, isCategoryKey } from '@broadcastr/core/prefs'
import type { App } from '../app'
import type { Queries } from './queries'
import type { Viewer } from './viewer'

/** A genre with fewer titles here than this is no group and no row */
const FEWEST = 4
/** Titles in a row of Discover, and the most a genre takes of what TMDB's own lists didn't have */
const ROW_MOST = 24
const GENRE_MOST = 300

export class Discover {
  constructor (private app: App, private queries: Queries) {}
  private get db () { return this.app.db }

  /** What is popular and new, of what there is here: each title's copies (data/picks.ts; set once that exists) */
  here?: (kind: 'movie' | 'series', list?: string) => string[][]
  /** TMDB's lists there is anything of: a row of Discover each, and a genre is a group as well */
  lists?: (kind: 'movie' | 'series') => string[]
  /** The titles of the group a key of that kind names: `picks`, or `picks:` and a list */
  titles (kind: 'movie' | 'series', groupKey: string): string[][] {
    const list = groupKey === PICKS ? undefined : groupKey.slice(PICKS.length + 1)
    const picked = this.here?.(kind, list) ?? []
    if (!list?.startsWith('genre:')) return picked
    // A genre: TMDB's best known of it first, then every other title here that it says is of that genre (what
    // was matched to it knows: a library's titles all are, a provider's once somebody has looked at them)
    const had = new Set(picked.flat())
    const more = (this.ofGenre().get(Number(list.slice('genre:'.length))) ?? []).filter((id) => !had.has(id))
    return [...picked, ...more.slice(0, GENRE_MOST).map((id) => [id])]
  }

  private genreIds: { v: string, map: Map<number, string[]> } | null = null
  /** The titles TMDB matched, by each of its genres' numbers (films and shows together: a list is of one kind) */
  private ofGenre () {
    const v = this.app.v('matches', 'art')
    if (this.genreIds?.v !== v) {
      const map = new Map<number, string[]>()
      // (in an order of their own: as they were stored, a title went to the end of its row once its page was opened)
      for (const r of this.db.stmt(
        "SELECT a.id id, j.value genre FROM art a, json_each(a.data, '$.genres') j WHERE json_extract(a.data, '$.manual') IS NOT 'none' ORDER BY a.id"
      ).iterate() as Iterable<{ id: string, genre: number }>) {
        const l = map.get(r.genre); if (l) l.push(r.id); else map.set(r.genre, [r.id])
      }
      this.genreIds = { v, map }
    }
    return this.genreIds.map
  }

  /**
   * Discover: a row for each of TMDB's lists and genres that there is enough of here, with what was added last and
   * the favourites among them. Each row is the beginning of a group, by the rules of that group (locks, kids).
   * What is in an earlier one of TMDB's lists isn't repeated in the next: they overlap a good deal.
   */
  async rows (viewer: Viewer, kind: 'movie' | 'series'): Promise<DiscoverRow<Movie | Series>[]> {
    const names = new Set(this.lists?.(kind) ?? [])
    if (!names.size) return []
    const rows: DiscoverRow<Movie | Series>[] = []
    const shown = new Set<string>()
    const row = async (key: string, name: string, fewest: number, once = false) => {
      let items = await this.queries.vodFor(viewer, kind, key)
      if (once) items = items.filter((x) => !shown.has(x.id))
      if (items.length < fewest) return
      const more = items.length > ROW_MOST
      items = items.slice(0, ROW_MOST)
      if (once) for (const x of items) shown.add(x.id)
      rows.push({ key, name, items, ...(more ? { more } : {}) })
    }
    for (const list of LISTS) {
      if (names.has(list)) await row(`${PICKS}:${list}`, listTitle(kind, list)!, 1, true)
      // (what is new here goes with what is new everywhere)
      if (list === 'fresh') await row('recent', 'Recently added', 1)
    }
    // What is watched most on each streaming service, where there is enough of it here to say so
    for (const [id] of SERVICES) {
      if (names.has(`on:${id}`)) await row(`${PICKS}:on:${id}`, listTitle(kind, `on:${id}`)!, FEWEST)
    }
    await row('fav', 'Your favourites', 1)
    // Your own folders and media servers, a row each
    for (const g of this.queries.groupsFor(viewer, kind)) {
      if (g.heading || g.locked || !isCategoryKey(g.key)) continue
      if (isOwnSource(this.queries.group(g.key)?.source_id ?? '')) await row(g.key, g.name, 1)
    }
    for (const [id, name] of GENRES[kind]) if (names.has(`genre:${id}`)) await row(`${PICKS}:genre:${id}`, name, FEWEST)
    return rows
  }
}

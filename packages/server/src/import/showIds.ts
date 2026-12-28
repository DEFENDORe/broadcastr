// The ids of a playlist's shows. A show goes by its group and its name, as a playlist says nothing else of it: with
// the group renamed ("Shows" to "EN | Shows"), or the show, it was another, all its episodes too, and favourites,
// progress and an admin's own groups pointed at nothing. Its episodes tell that it is the same one: a show that is
// new takes over the id of one that is gone if they plainly have the same episodes. As with the items themselves
// (itemIds.ts), its row says from then on which id goes with that group and name.

import { hash } from '@broadcastr/core/lib/util'
import type { Episode, Series } from '@broadcastr/core/types'
import type { Db } from '../db/sqlite'
import { tail, type ItemIds } from './itemIds'

interface Row { id: string, name: string, grp: string }

export class ShowIds {
  /** What was there before, by id */
  private before = new Map<string, Row>()
  /** Shows that go with another id than the one made from their group and name */
  private given = new Map<string, string>()
  private taken: Set<string>

  constructor (private db: Db, private sourceId: string) {
    for (const r of db.all<Row>('SELECT id, name, grp FROM series WHERE source_id = ?', sourceId)) {
      this.before.set(r.id, r)
      const made = this.made(r.grp, r.name)
      if (made !== r.id) this.given.set(made, r.id)
    }
    this.taken = new Set(this.given.values())
  }

  private made (group: string, name: string) {
    return `${this.sourceId}:s:${hash(group + '|' + name.toLowerCase())}`
  }

  of (group: string, name: string): string {
    const made = this.made(group, name)
    // (another show took this id over, and now there is one again in the group it came from)
    return this.given.get(made) ?? (this.taken.has(made) ? made + '+' : made)
  }

  /** Once the whole list is here, before it is written, and before the episodes look for the ids they had */
  carryOver (shows: Map<string, Series>, episodes: Episode[], ids: ItemIds<'episodes'>) {
    const fresh = new Map([...shows].filter(([id]) => !this.before.has(id)))
    const gone = new Map([...this.before].filter(([id]) => !shows.has(id)))
    if (!fresh.size || !gone.size) return
    // What tells an episode: its address, and after a new login the last part of that with the name of the show
    const signs = (e: { url?: string | null, season: number, episode: number }, show: string) =>
      [e.url ?? '', `${show.toLowerCase()}\u0000${tail(e.url)}\u0000${e.season}\u0000${e.episode}`]
    const had = [new Map<string, string | null>(), new Map<string, string | null>()]
    const sizes = new Map<string, number>()
    const count = (m: Map<string, number>, id: string) => m.set(id, (m.get(id) ?? 0) + 1)
    for (const e of this.db.raw.prepare(
      'SELECT series_key, url, season, episode FROM episodes WHERE series_key IN (SELECT id FROM series WHERE source_id = ?)'
    ).iterate(this.sourceId) as unknown as Iterable<{
      series_key: string, url: string | null, season: number, episode: number
    }>) {
      const show = gone.get(e.series_key)
      if (!show) continue
      count(sizes, show.id)
      // (what two of them had says nothing: null)
      signs(e, show.name).forEach((s, i) => {
        const of = had[i].get(s)
        had[i].set(s, of === undefined || of === show.id ? show.id : null)
      })
    }
    /** How many episodes each new show shares with each that is gone */
    const shared = new Map<string, Map<string, number>>()
    const mine = new Map<string, Episode[]>()
    for (const e of episodes) {
      const show = fresh.get(e.seriesKey)
      if (!show) continue
      const list = mine.get(show.id)
      if (list) list.push(e); else mine.set(show.id, [e])
      const [byUrl, byTail] = signs(e, show.name).map((s, i) => had[i].get(s))
      const was = byUrl ?? byTail
      if (!was) continue
      if (!shared.has(show.id)) shared.set(show.id, new Map())
      count(shared.get(show.id)!, was)
    }
    // The one it shares most with, if it is the other's first too, and they have half of the smaller one in common
    const back = new Map<string, Map<string, number>>()
    for (const [now, by] of shared) {
      for (const [was, n] of by) {
        if (!back.has(was)) back.set(was, new Map())
        back.get(was)!.set(now, n)
      }
    }
    for (const [now, by] of shared) {
      const was = most(by)
      if (!was || most(back.get(was)!) !== now) continue
      const list = mine.get(now)!
      if (by.get(was)! * 2 < Math.min(list.length, sizes.get(was)!)) continue
      const show = shows.get(now)!
      shows.delete(now)
      show.id = was
      shows.set(was, show)
      for (const e of list) { e.seriesKey = was; ids.move(was, e) }
    }
  }
}

/** Which has the most; undefined when two have as many */
function most (by: Map<string, number>): string | undefined {
  const [first, second] = [...by].sort((a, b) => b[1] - a[1])
  return second && second[1] === first[1] ? undefined : first[0]
}

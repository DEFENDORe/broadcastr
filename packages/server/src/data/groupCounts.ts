// The numbers beside the groups: walks through what there is, by the rules of the lists (Queries.makeChannels and
// makeVod), and counts the lines each group's list has. How lines are counted is in counts.ts.

import type { ItemKind, Movie } from '@broadcastr/core/types'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { vodKey } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Copies } from './copies'
import { Counted, Each, Titles, type Copy, type Counts, type Place } from './counts'
import type { Guides } from './guides'
import type { Joins } from './joins'
import { groupIdOf, type Lineup } from './lineup'
import type { Queries } from './queries'
import { atOnce, rowsOf } from './steps'
import type { Viewer } from './viewer'
import { CHANNEL_COLS, toChannel } from '../db/rows'

export class GroupCounts {
  constructor (
    private app: App,
    private queries: Queries,
    private joins: Joins,
    private lineup: Lineup,
    private guides: Guides,
    private copies: Copies
  ) {}
  private get db () { return this.app.db }
  private get catalog () { return this.queries.catalog }

  /** The numbers beside the groups, the latest few: profiles with the same settings share them */
  private counted = new Map<string, Counts>()
  private counting = new Map<string, Promise<void>>()

  private countsKey (viewer: Viewer, kind: ItemKind) {
    return (kind === 'live' ? this.queries.channelsKey(viewer, 'counts') : this.queries.vodKey(viewer, kind, 'counts'))!
  }

  /**
   * How many lines the lists of the groups have, by the rules of `makeChannels` and `makeVod`, in one walk through
   * what there is: without putting a single list together. Kept until something it was counted from changes.
   */
  of (viewer: Viewer, kind: ItemKind): Counts {
    const key = this.countsKey(viewer, kind)
    const hit = this.counted.get(key)
    if (hit) return hit
    const walk = kind === 'live' ? this.countChannels(viewer) : this.countVod(viewer, kind)
    return this.keepCounts(key, atOnce(walk))
  }

  private keepCounts (key: string, counts: Counts) {
    if (this.counted.size >= 12) this.counted.delete(this.counted.keys().next().value!)
    this.counted.set(key, counts)
    return counts
  }

  /**
   * The same a little at a time, so that nobody waits for it: with 100,000 titles it is a second's work, after each
   * import. Awaited before `groupsFor`, which then has the numbers.
   */
  first (viewer: Viewer, kind: ItemKind): Promise<void> {
    const key = this.countsKey(viewer, kind)
    if (this.counted.has(key)) return Promise.resolve()
    let run = this.counting.get(key)
    if (!run) {
      run = (async () => {
        const walk = kind === 'live' ? this.countChannels(viewer) : this.countVod(viewer, kind)
        for (;;) {
          const step = walk.next()
          if (step.done) { this.keepCounts(key, step.value); return }
          await new Promise((resolve) => setImmediate(resolve))
        }
      })().finally(() => this.counting.delete(key))
      this.counting.set(key, run)
    }
    return run
  }

  /** What a viewer sees of what is in a group: nothing, or where it is listed */
  private placeFor (viewer: Viewer, kind: ItemKind, sourceId: string, group: string): Place | undefined {
    const adult = (viewer.prefs.hideAdult || viewer.kids) && ADULT.test(group)
    if (viewer.kids && adult) return undefined
    const id = groupIdOf(kind, { sourceId, group })
    return { group: id, source: sourceId, spans: !adult && !this.lineup.hiddenGroups.has(id) }
  }

  private * countChannels (viewer: Viewer): Generator<undefined, Counts> {
    const p = viewer.prefs
    const on = new Set(this.catalog.enabledIds())
    const lines = new Counted<string>(() => new Set<string>(), on.size > 1)
    const hidden = p.showHidden ? new Set<string>() : this.lineup.hidden
    // What was merged by hand has a guide when any of it has, wherever that is listed
    const byHand = p.combineVariants && p.hideNoGuide && this.joins.any
    const without: [string, Place][] = []
    const guided = new Set<string>()
    // (only where channels without a guide are left out does it matter which have one)
    yield * rowsOf(this.db, 'channels', p.hideNoGuide ? CHANNEL_COLS : 'id, source_id, name, grp', (r) => {
      const c = { id: r.id as string, sourceId: r.source_id as string, name: r.name as string }
      if (!on.has(c.sourceId) || hidden.has(c.id)) return
      const place = this.placeFor(viewer, 'live', c.sourceId, (r.grp as string | null) ?? '')
      if (!place) return
      const line = p.combineVariants ? this.joins.key(c) : c.id
      const joined = byHand && !!this.joins.joined(c)
      if (!p.hideNoGuide || this.guides.withGuide([toChannel(r)])[0].epgKey) {
        lines.add(line, place)
        if (joined) guided.add(line)
      } else if (joined) without.push([line, place])
    })
    for (const [line, place] of without) if (guided.has(line)) lines.add(line, place)
    return lines.counts()
  }

  private * countVod (viewer: Viewer, kind: 'movie' | 'series'): Generator<undefined, Counts> {
    const on = new Set(this.catalog.enabledIds())
    const merge = viewer.prefs.combineVariants
    const lines = new Counted<Copy>(() => merge ? new Titles() : new Each(), on.size > 1)
    const levels = viewer.kids ? this.queries.parental.levels() : undefined
    const { byId, alone } = this.copies.tmdbIndex(kind)
    type Light = { id: string, source_id: string, name: string, year: string | null, grp: string | null }
    const count = (r: Light) => {
      const group = r.grp ?? ''
      const place = this.placeFor(viewer, kind, r.source_id, group)
      if (!place || !this.queries.kidsOk(viewer, { id: r.id, group }, levels)) return
      // (one of your own folders goes by what TMDB calls it)
      const x = this.copies.matched({
        id: r.id, sourceId: r.source_id, name: r.name, year: r.year ?? undefined,
      } as Movie)
      lines.add({ id: r.id, key: vodKey(x.name, x.year), tmdb: byId.get(r.id), alone: alone.has(r.id) }, place)
    }
    // (your own come first in the lists, and which copy comes first may say which year a title is of)
    const later: Light[] = []
    const own = [...on].some(isOwnSource)
    yield * rowsOf(this.db, kind === 'movie' ? 'movies' : 'series', 'id, source_id, name, year, grp', (r) => {
      if (!on.has(r.source_id as string)) return
      if (own && !isOwnSource(r.source_id as string)) later.push(r as unknown as Light)
      else count(r as unknown as Light)
    })
    for (let i = 0; i < later.length; i++) {
      count(later[i])
      if (i % 1000 === 999) yield
    }
    return lines.counts()
  }
}

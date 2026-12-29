// The versions of a channel (HD, FHD …): which there are, and which of them keep what was shown (catch-up), so that
// all of them can offer it.

import type { Channel } from '@broadcastr/core/types'
import { archiveDays } from '@broadcastr/core/lib/catchup'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { mergeVariants } from '@broadcastr/core/lib/variants'
import type { App } from '../app'
import type { Catalog } from './catalog'
import type { Guides } from './guides'
import type { Joins } from './joins'
import type { Lineup } from './lineup'
import type { Viewer } from './viewer'
import { CHANNEL_COLS, channelsByIds, copyRow, toChannel } from '../db/rows'

export class Versions {
  constructor (
    private app: App, private catalog: Catalog, private joins: Joins, private lineup: Lineup, private guides: Guides
  ) {}
  private get db () { return this.app.db }

  /** The channels that have more than one version, with the ids of those (looked through once for each import) */
  private several = { v: '', of: new Map<string, string[]>() }
  private versionIds () {
    const v = this.app.v('channels', 'joins')
    if (this.several.v === v) return this.several.of
    const of = new Map<string, string[]>()
    for (const r of this.db.stmt('SELECT id, source_id, name FROM channels').iterate() as
      Iterable<{ id: string, source_id: string, name: string }>) {
      const key = this.joins.key({ id: r.id, sourceId: r.source_id, name: r.name })
      const ids = of.get(key)
      if (ids) ids.push(r.id)
      else of.set(key, [r.id])
    }
    for (const [key, ids] of of) if (ids.length < 2) of.delete(key)
    this.several = { v, of }
    return of
  }

  /**
   * Every version of a channel, the one that plays first at the front, wherever they are listed: what the player
   * offers to change to. Only the channel itself where there is no other, or versions aren't combined.
   */
  streamsOf (viewer: Viewer, ch: Channel): Channel[] {
    const p = viewer.prefs
    if (!p.combineVariants) return [ch]
    const ids = this.versionIds().get(this.joins.key(ch))
    if (!ids) return [ch]
    const on = this.catalog.enabledIds()
    const hidden = this.lineup.hidden
    const list = channelsByIds(this.db, ids).filter((c) => c.id === ch.id || (on.includes(c.sourceId)
      && (p.showHidden || !hidden.has(c.id)) && !((p.hideAdult || viewer.kids) && ADULT.test(c.group))))
    const [row] = mergeVariants(this.guides.withGuide(list), p.qualityPref, this.lineup.first, this.joins.key)
    // (which of them keep what was shown, and the one that is played from unless another is asked for)
    const from = this.withArchive(ch).id
    return (row.variants ?? [ch]).map((v) => {
      const days = this.readArchives().own.has(v.id) ? archiveDays(v) : 0
      return days ? copyRow(v, { keeps: days, ...(v.id === from ? { keepsFirst: true } : {}) }) : v
    })
  }

  /** Who has an archive, and of what the versions of a channel have in common: all that have one, the longest first */
  private archives = { v: '', own: new Set<string>(), of: new Map<string, Channel[]>() }
  readArchives () {
    const v = this.app.v('channels', 'joins')
    if (this.archives.v !== v) {
      const own = new Set<string>()
      const of = new Map<string, Channel[]>()
      for (const r of this.db.all(`SELECT ${CHANNEL_COLS} FROM channels WHERE archive_days > 0 OR catchup IS NOT NULL`)) {
        const c = toChannel(r)
        if (!archiveDays(c)) continue
        own.add(c.id)
        const key = this.joins.key(c)
        const list = of.get(key)
        if (list) list.push(c); else of.set(key, [c])
      }
      // (a stable sort: of two that keep as long, the one the provider lists first)
      for (const list of of.values()) list.sort((a, b) => archiveDays(b) - archiveDays(a))
      this.archives = { v, own, of }
    }
    return this.archives
  }

  /** The versions of a channel that have an archive, the one with the longest first */
  archivesOf (ch: Channel): Channel[] { return this.readArchives().of.get(this.joins.key(ch)) ?? [] }

  /**
   * The version of a channel to ask for what it has shown: often only one of them (HD, FHD…) has an archive, and
   * it is offered for all of them (offerArchive). Where several have one: the one that is asked for (`via`, as a
   * player does that changed stream), else the one an admin chose, else the channel itself, else the longest.
   * The channel itself when none has one.
   */
  withArchive (ch: Channel, via?: string): Channel {
    const list = this.archivesOf(ch)
    if (!list.length) return ch
    const chosen = this.lineup.archive
    return (via ? list.find((c) => c.id === via) : undefined)
      ?? list.find((c) => chosen.has(c.id))
      ?? list.find((c) => c.id === ch.id)
      ?? list[0]
  }

  /** A channel by itself (a favourite, one watched, one searched for) has the archive of its other versions too */
  offerArchive (channels: Channel[]): Channel[] {
    return channels.map((c) => {
      const days = archiveDays(c) ? 0 : archiveDays(this.withArchive(c))
      return days ? copyRow(c, { archiveDays: days }) : c
    })
  }
}

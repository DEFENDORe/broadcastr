// Settings → IPTV Manager → Channels: every channel there is, hidden ones too, with its versions and what an admin
// chose for it by hand.

import type { Channel, ManagedChannel, ManagedChannels, ManagedFilter } from '@broadcastr/core/types'
import { archiveDays } from '@broadcastr/core/lib/catchup'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { collator } from '@broadcastr/core/lib/util'
import { givenName, mergeVariants, versionKey, type ChannelWithVariants } from '@broadcastr/core/lib/variants'
import type { App } from '../app'
import type { Catalog } from './catalog'
import type { Guides } from './guides'
import type { GuideShifts } from './guideShift'
import type { Joins } from './joins'
import type { Lineup } from './lineup'
import type { ListCache } from './listCache'
import { asGiven } from './looks'
import type { Versions } from './versions'
import type { Viewer } from './viewer'
import { CHANNEL_COLS, lookOf, toChannel } from '../db/rows'

export class Managed {
  /** Set by the server: channels of a guide whose times are off */
  shifts?: GuideShifts

  constructor (
    private app: App,
    private catalog: Catalog,
    private joins: Joins,
    private lineup: Lineup,
    private guides: Guides,
    private versions: Versions,
    private lists: ListCache
  ) {}
  private get db () { return this.app.db }

  /**
   * Every channel the viewer has, hidden ones too: a row for each, as the guide has them, with its versions and
   * what was chosen for it by hand
   */
  private all (viewer: Viewer): Promise<ManagedChannel[]> {
    const p = viewer.prefs
    const key = JSON.stringify([
      'manage',
      this.app.v('channels', 'chanPrefs', 'epg', 'pins', 'sources', 'joins', 'looks', 'shifts'),
      p.combineVariants,
      p.qualityPref,
      p.hideAdult,
      viewer.kids,
      this.catalog.enabledIds(),
    ])
    return this.lists.get(key, async () => {
      await this.guides.guidesFirst()
      const on = new Set(this.catalog.enabledIds())
      let list: Channel[] = []
      for (const r of this.db.stmt(
        `SELECT ${CHANNEL_COLS} FROM channels`
      ).iterate() as Iterable<Record<string, unknown>>) {
        if (on.has(r.source_id as string)) list.push(toChannel(r))
      }
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list.sort((a, b) => (a.num ?? 1e9) - (b.num ?? 1e9) || collator.compare(a.name, b.name))
      const first = this.lineup.first
      const hidden = this.lineup.hidden
      const pins = this.guides.pins()
      const shifts = this.shifts?.all()
      const names = on.size > 1 ? this.catalog.names() : undefined
      const rows: ChannelWithVariants[] = p.combineVariants
        ? mergeVariants(this.guides.giveGuide(list), p.qualityPref, first, this.joins.key)
        : this.guides.giveGuide(list)
      // Where a version that was taken out came from: the channel that still has the others of its name
      const homes = new Map<string, ChannelWithVariants>()
      if (this.joins.any) {
        for (const c of rows) {
          if (!this.joins.alone(c)) for (const v of c.variants ?? [c]) homes.set(versionKey(v), c)
        }
      }
      const kept = this.versions.readArchives().own
      const chosen = this.lineup.archive
      return rows.map((c): ManagedChannel => {
        const versions = c.variants ?? [c]
        const alone = versions.length === 1 && this.joins.alone(c)
        const home = alone ? homes.get(versionKey(c)) : undefined
        const ids = versions.map((v) => v.id)
        const pinned = ids.map((id) => pins.get(id)).find((k) => k !== undefined)
        // Of a channel joined by hand: which of the joined channels each version is of, by their names
        const joined = versions.length > 1 && versions.some((v) => this.joins.joined(v))
        const parts = joined ? [...new Set(versions.map(versionKey))] : []
        const look = versions.map((v) => lookOf(asGiven(v))).find(Boolean)
        const shift = c.epgKey ? shifts?.get(c.epgKey) : undefined
        return {
          id: c.id,
          name: c.name,
          ...(c.given ? { given: c.given } : {}),
          ...(look?.name ? { named: true } : {}),
          ...(look?.logo ? { ownLogo: true } : {}),
          ...(shift ? { shift } : {}),
          group: c.group,
          source: names?.get(c.sourceId),
          logo: c.logo,
          ids,
          hidden: ids.every((id) => hidden.has(id)),
          guide: c.epgKey ? { key: c.epgKey, name: '' } : undefined,
          guideBy: pinned === undefined ? 'auto' : pinned ? 'hand' : 'none',
          versions: versions.length > 1
            ? versions.map((v) => ({
              id: v.id,
              label: (v as ChannelWithVariants).quality || givenName(v),
              name: givenName(v),
              group: v.group,
              source: names?.get(v.sourceId),
              ...(joined ? { part: parts.indexOf(versionKey(v)) } : {}),
              ...(kept.has(v.id) ? { keeps: archiveDays(v) } : {}),
            }))
            : undefined,
          first: ids.find((id) => first.has(id)),
          // (catch-up: which version it is played from, and whether somebody chose that)
          ...(ids.filter((id) => kept.has(id)).length > 1
            ? {
              archive: this.versions.withArchive(c).id,
              archiveBy: ids.some((id) => chosen.has(id)) ? 'hand' : 'auto',
            }
            : {}),
          ...(joined ? { joined } : {}),
          ...(alone ? { alone } : {}),
          ...(home ? { home: { ids: (home.variants ?? [home]).map((v) => v.id), name: home.name } } : {}),
        }
      })
    })
  }

  /** Those of them that are called `q`, of one kind, so many at most: for Settings → Channels */
  async find (viewer: Viewer, q: string, show: ManagedFilter, limit: number): Promise<ManagedChannels> {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const all = await this.all(viewer)
    let found = !words.length ? all : all.filter((c) => {
      const text = (c.name + ' ' + (c.given ?? '') + ' ' + c.group).toLowerCase()
      return words.every((w) => text.includes(w))
    })
    // What was searched for is looked at from the top, and a provider's own order puts its event channels where
    // it likes: fifty called "… PPV 1" to "… PPV 50" came before the channel itself. So those called it come
    // before those only in a group called it, and those with a guide of their own before those without
    if (words.length) {
      const place = (c: ManagedChannel) => {
        const name = c.name.toLowerCase()
        return (words.every((w) => name.includes(w)) ? 0 : 2) + (c.guide && !c.guide.key.startsWith('event|') ? 0 : 1)
      }
      const at = new Map(found.map((c) => [c, place(c)]))
      found = [...found].sort((a, b) => at.get(a)! - at.get(b)!)
    }
    const kinds: Record<ManagedFilter, (c: ManagedChannel) => boolean> = {
      all: () => true,
      hidden: (c) => c.hidden,
      guide: (c) => c.guideBy !== 'auto' || !!c.shift,
      look: (c) => !!c.named || !!c.ownLogo,
      version: (c) => !!c.first,
      // (made of several, by their names or by hand, or one that was taken out of such a channel)
      joined: (c) => !!c.versions || !!c.alone,
    }
    const byHand = (c: ManagedChannel) => !!c.joined || !!c.alone
    const counts = {} as Record<ManagedFilter, number>
    for (const k of Object.keys(kinds) as ManagedFilter[]) counts[k] = found.filter(kinds[k]).length
    let of = found.filter(kinds[show] ?? kinds.all)
    // Thousands are one by their names: what somebody did is at the top, where it can be found and undone
    if (show === 'joined') of = [...of.filter(byHand), ...of.filter((c) => !byHand(c))]
    return { rows: this.guidesNamed(of.slice(0, limit)), counts, hand: found.filter(byHand).length }
  }

  /** The one of them that `channelId` is a version of */
  async of (viewer: Viewer, channelId: string): Promise<ManagedChannel | undefined> {
    const row = (await this.all(viewer)).find((c) => c.ids.includes(channelId))
    return row && this.guidesNamed([row])[0]
  }

  /** What their guides are called and which guide each is from: looked up for the few that are shown */
  private guidesNamed (rows: ManagedChannel[]): ManagedChannel[] {
    const keys = [...new Set(rows.map((c) => c.guide?.key).filter((k): k is string => !!k && !k.startsWith('event|')))]
    const found = new Map(keys.length
      ? this.db.all<{ id: string, display: string | null, epg_source_id: string }>(
        `SELECT id, display, epg_source_id FROM epg_channels WHERE id IN (${keys.map(() => '?').join(',')})`,
        ...keys
      ).map((g) => [g.id, g])
      : [])
    // (a provider's own guide is called after it: its name says enough)
    const from = new Map(this.catalog.epgs().map((e) => [e.id, e.name.replace(/ \(provider guide\)$/, '')]))
    const guide = (key: string) => key.startsWith('event|')
      ? { key, name: 'Made from the channel’s name' }
      : {
        key,
        name: found.get(key)?.display || key.slice(key.indexOf('|') + 1),
        source: from.get(found.get(key)?.epg_source_id ?? ''),
      }
    return rows.map((c) => (c.guide ? { ...c, guide: guide(c.guide.key) } : c))
  }
}

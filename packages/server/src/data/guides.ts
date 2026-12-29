// Which guide a channel gets its programmes from: found by its tvg-id or its name in the guides there are, in the order
// they have in Settings, or chosen by hand (`epg_pins`).

import type { Channel } from '@broadcastr/core/types'
import { HOUR } from '@broadcastr/core/lib/util'
import { channelNames } from '@broadcastr/core/lib/epgMatch'
import { freeGuide, guideSuits } from '@broadcastr/core/lib/freeGuides'
import { baseName, givenName } from '@broadcastr/core/lib/variants'
import type { App } from '../app'
import type { Catalog } from './catalog'
import { CHANNEL_COLS, channelsByIds, copyRow, toChannel } from '../db/rows'
import { HttpError } from '../http/router'
import { asGiven } from './looks'
import { paced } from './steps'

/** What a guide writes when it has the channel but doesn't know what is on */
const NOTHING =
  /^\W*(no (tv )?(info\w*|data|programm?e?s?|program\w*|guide|epg|event|listing|schedule)\b.*|to be announced|tba|sign(ed)? off|off[- ]air|not available|unavailable|untitled|cha[iî]ne non disponible|keine (programm)?informationen?.*)\W*$/i

export class Guides {
  constructor (private app: App, private catalog: Catalog) {}
  private get db () { return this.app.db }

  private guides: {
    /** Which guide channels have anything to say, as far as that was asked */
    says: Map<string, boolean>
    v: string
    epg: string
    until: number
    /** Every channel's guide, looked up a little at a time (guidesFirst) */
    all?: Promise<void>
    list: { id: string, country?: string, byName: Map<string, string>, ids: Set<string> }[]
    events: Set<string>
    found: Map<string, string | undefined>
  }
    | null = null
  private guideMaps () {
    const v = this.app.v('epg', 'channels')
    const now = Date.now()
    // (looked at again now and then without a change too: a guide can run out)
    if (this.guides && this.guides.v === v && now < this.guides.until) return this.guides
    const list = this.catalog.epgs().filter((e) => e.enabled).map((src) => {
      const byName = new Map<string, string>()
      const ids = new Set<string>()
      for (const c of this.db.all<{ id: string, names: string }>(
        'SELECT id, names FROM epg_channels WHERE epg_source_id = ?',
        src.id
      )) {
        ids.add(c.id)
        for (const nm of JSON.parse(c.names) as string[]) if (!byName.has(nm)) byName.set(nm, c.id)
      }
      return { id: src.id, country: freeGuide(src.url)?.country, byName, ids }
    })
    const events = new Set(this.db.all<{ k: string }>(
      "SELECT DISTINCT epg_key k FROM programmes WHERE epg_key >= 'event|' AND epg_key < 'event}'"
    ).map((r) => r.k))
    const epg = this.app.v('epg')
    const before = this.guides?.epg === epg && now < this.guides.until ? this.guides : undefined
    this.guides = {
      v, epg, until: before?.until ?? now + HOUR, list, events, found: new Map(), says: before?.says ?? new Map(),
    }
    return this.guides
  }

  /** Has a guide channel anything to say about now or later, beside "No information"? */
  private hasProgrammes (key: string) {
    const next = this.db.stmt(
      'SELECT title FROM programmes WHERE epg_key = ? AND stop > ? ORDER BY start LIMIT 4'
    ).all(key, Date.now()) as { title: string }[]
    return next.some((p) => !NOTHING.test(p.title))
  }

  /**
   * The guide channel for a channel. The guides are asked in the order of the list in Settings, and
   * one that has the channel but no programmes for it is passed over. The loosest names ("~") are
   * tried only when no guide knows a surer one.
   */
  private findGuide (shown: Channel): string | undefined {
    // (by what its provider calls it: a name somebody gave it says how it is listed, not what it is)
    const c = asGiven(shown)
    const { list, events, says } = this.guideMaps()
    // What an event channel's own name says is the most exact there is
    if (events.has('event|' + c.id)) return 'event|' + c.id
    // (the versions of a channel, and channels called alike, ask for the same ones)
    const has = (key: string) => {
      let is = says.get(key)
      if (is === undefined) says.set(key, is = this.hasProgrammes(key))
      return is
    }
    const names = c.tvgName ? [...channelNames(c.name), ...channelNames(c.tvgName)] : channelNames(c.name)
    const suits = list.map((g) => guideSuits(g.country, c))
    let empty: string | undefined
    for (const loose of [false, true]) {
      const wanted = names.filter((n) => n.startsWith('~') === loose)
      for (const [i, g] of list.entries()) {
        const byId = !loose && c.tvgId && g.ids.has(`${g.id}|${c.tvgId}`) ? `${g.id}|${c.tvgId}` : undefined
        const keys = [byId, ...(suits[i] ? wanted.map((n) => g.byName.get(n)) : [])]
        for (const key of keys) {
          if (!key) continue
          if (has(key)) return key
          empty ??= key
        }
      }
    }
    return empty
  }

  /** The guide of every channel, a little at a time: awaited before a list needs all of them at once */
  guidesFirst (): Promise<void> {
    const g = this.guideMaps()
    return g.all ??= paced(this.lookUpGuides(g)).catch((e) => { g.all = undefined; throw e })
  }
  private * lookUpGuides (g: NonNullable<Guides['guides']>): Generator<undefined, void> {
    let last = 0
    const st = this.db.stmt(`SELECT rowid AS at, ${CHANNEL_COLS} FROM channels WHERE rowid > ? ORDER BY rowid LIMIT 500`)
    // (a newer import: whoever waits for that asks again)
    while (this.guides === g) {
      const rows = st.all(last) as Record<string, unknown>[]
      yield
      for (const r of rows) {
        if (this.guides !== g || this.guideMaps() !== g) return
        if (!g.found.has(r.id as string)) g.found.set(r.id as string, this.findGuide(toChannel(r)))
        yield
      }
      if (rows.length < 500) return
      last = Number(rows[rows.length - 1].at)
    }
  }

  private pinsCache: { v: string, map: Map<string, string> } | null = null
  pins () {
    const v = this.app.v('pins')
    if (this.pinsCache?.v === v) return this.pinsCache.map
    const map = new Map(this.db.all<{ channel_id: string, epg_key: string }>(
      'SELECT channel_id, epg_key FROM epg_pins'
    ).map((r) => [r.channel_id, r.epg_key]))
    this.pinsCache = { v, map }
    return map
  }

  /**
   * Chooses the guide of a channel by hand: '' is no guide, undefined leaves it to broadcastr again. A channel
   * comes with all its versions (HD, SD …), since they are one row in the guide: a version left out would lend
   * the row the guide it has, and any of them may be the one that plays.
   */
  setPins (channelIds: string[], epgKey: string | undefined) {
    if (epgKey && !this.db.get('SELECT 1 FROM epg_channels WHERE id = ?', epgKey)) {
      throw new HttpError(404, 'That guide channel is no longer there. Open the list again and pick another.')
    }
    this.db.tx(() => {
      for (const id of channelIds) {
        if (epgKey === undefined) this.db.run('DELETE FROM epg_pins WHERE channel_id = ?', id)
        else this.db.run('INSERT OR REPLACE INTO epg_pins (channel_id, epg_key) VALUES (?, ?)', id, epgKey)
      }
    })
    this.app.changed(['pins', 'channels'])
  }

  clearPins () { this.db.run('DELETE FROM epg_pins'); this.app.changed(['pins', 'channels']) }

  /** How many channels have a guide chosen by hand (the versions of one are one channel) */
  pinnedCount () {
    return new Set(channelsByIds(this.db, [...this.pins().keys()])
      .map((c) => c.sourceId + '|' + baseName(givenName(c)))).size
  }

  /** The guide of a channel, given with its versions: its own, else the first that one of them has */
  guideOf (channelIds: string[]) {
    return this.withGuide(channelsByIds(this.db, channelIds)).find((c) => c.epgKey)?.epgKey
  }

  /** Copies of the channels with `epgKey` set to their matched guide channel. */
  withGuide (channels: Channel[]): Channel[] {
    const { found } = this.guideMaps()
    const pins = this.pins()
    return channels.map((c) => {
      const pinned = pins.get(c.id)
      if (pinned === undefined && !found.has(c.id)) found.set(c.id, this.findGuide(c))
      const key = pinned !== undefined ? (pinned || undefined) : found.get(c.id)
      return key === c.epgKey ? c : copyRow(c, { epgKey: key })
    })
  }

  /** The same for channels only just read, which nobody else has: set, not copied */
  giveGuide (channels: Channel[]): Channel[] {
    const { found } = this.guideMaps()
    const pins = this.pins()
    for (const c of channels) {
      const pinned = pins.get(c.id)
      if (pinned === undefined && !found.has(c.id)) found.set(c.id, this.findGuide(c))
      const key = pinned !== undefined ? (pinned || undefined) : found.get(c.id)
      if (key) c.epgKey = key; else delete c.epgKey
    }
    return channels
  }

  allGuideChannels () {
    const out: { key: string, name: string, source: string }[] = []
    for (const src of this.catalog.epgs().filter((e) => e.enabled)) {
      for (const c of this.db.all<{ id: string, display: string | null }>(
        'SELECT id, display FROM epg_channels WHERE epg_source_id = ?',
        src.id
      )) {
        out.push({ key: c.id, name: c.display || c.id.slice(src.id.length + 1), source: src.name })
      }
    }
    return out
  }
}

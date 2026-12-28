// The lists the UI shows: groups, channels (with guide matches and merged quality versions),
// movies & series, search, guide programmes.

import { isOwnSource, collator, HOUR } from '@broadcastr/core/lib/util'
import type { Parental } from './parental'
import type { Art } from '@broadcastr/core/lib/artInfo'
import type {
  Channel, Group, ItemKind, Movie, Series, Episode, Programme, Source,
  ManagedChannel, ManagedChannels, ManagedFilter,
} from '@broadcastr/core/types'
import {
  ALL_OF, MY_GROUP, PICKS, isCategoryKey, isPicks, type GroupEntry, type UserPrefs,
} from '@broadcastr/core/prefs'
import { GENRES, LISTS, SERVICES, listTitle, type DiscoverRow } from '@broadcastr/core/lib/discover'
import { fold, hasWords, meant, rank } from '@broadcastr/core/lib/searchWords'
import { usualAt } from '@broadcastr/core/lib/usual'
import { channelNames } from '@broadcastr/core/lib/epgMatch'
import { freeGuide, guideSuits } from '@broadcastr/core/lib/freeGuides'
import { isDated } from '@broadcastr/core/lib/eventName'
import { sportyChannel } from '@broadcastr/core/sports/match'
import {
  baseName, givenName, mergeVariants, versionKey, type ChannelWithVariants,
} from '@broadcastr/core/lib/variants'
import type { Joins } from './joins'
import type { Lineup } from './lineup'
import { asGiven } from './looks'
import { tagOf } from '@broadcastr/core/lib/tidyName'
import type { GuideShifts } from './guideShift'
import { archiveDays } from '@broadcastr/core/lib/catchup'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { mergeVod, vodKey, sortVersions, setPreferredLang } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Catalog } from './catalog'
import {
  CHANNEL_COLS, MOVIE_COLS, SERIES_COLS, EPISODE_COLS, PROGRAMME_COLS, toChannel, lookOf, shownName, toMovie, toSeries,
  toEpisode, toGroup, toProgramme, copyRow,
} from '../db/rows'
import { HttpError } from '../http/router'
import { Counted, Each, Titles, type Copy, type Counts, type Place } from './counts'
import { SMALL, programmesCalled, programmesWith, type Called } from './guideWords'
import { ListCache } from './listCache'

/** What a guide writes when it has the channel but doesn't know what is on */
const NOTHING =
  /^\W*(no (tv )?(info\w*|data|programm?e?s?|program\w*|guide|epg|event|listing|schedule)\b.*|to be announced|tba|sign(ed)? off|off[- ]air|not available|unavailable|untitled|cha[iî]ne non disponible|keine (programm)?informationen?.*)\W*$/i

/** An IPTV provider, as opposed to your own library or a media server */
const isProvider = (s: Source) => s.type === 'xtream' || s.type === 'm3u'

/** How far back what was watched says what is usually on (ms) */
const USUAL_FROM = 60 * 86400_000
/** A search of more words than this isn't put right: it is a sentence, and each word costs a look at every word */
const MOST_WORDS = 6
/** A genre with fewer titles here than this is no group and no row */
const FEWEST = 4
/** Titles in a row of Discover, and the most a genre takes of what TMDB's own lists didn't have */
const ROW_MOST = 24
const GENRE_MOST = 300

export interface Viewer {
  id: string
  prefs: UserPrefs
  kids?: boolean
  /** Kids profile: highest age rating shown (1–3) */
  maxRating?: number
  /** Kids profile: show titles with no rating */
  allowUnrated?: boolean
}

/** The channels by the guide they have, and those without one that may show a game */
interface ByGuide { byKey: Map<string, Channel[]>, sporty: Channel[] }

/**
 * What a list is of, going by what it is kept under (channelsKey, vodKey, managed): all of it but the version of the
 * data, which is the second thing in the manager's and the fourth in the others.
 */
const listedIn = (key: string) => {
  const parts = JSON.parse(key) as unknown[]
  parts.splice(parts[0] === 'manage' ? 1 : 3, 1)
  return JSON.stringify(parts)
}

/** How long a step of `paced` may be (ms) */
const STEP = 8

/** Does something that says where it may be interrupted, and lets everything else that waits go first now and then */
export async function paced<T> (steps: Generator<unknown, T>): Promise<T> {
  for (let until = performance.now() + STEP; ;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() < until) continue
    await new Promise((r) => setImmediate(r))
    until = performance.now() + STEP
  }
}
/** The same in one go */
export function atOnce<T> (steps: Generator<unknown, T>): T {
  for (;;) { const step = steps.next(); if (step.done) return step.value }
}
/** By name, as `sort` would: sorted some at a time and then joined, as a hundred thousand names take a second */
function * sortedByName<T extends { name: string }> (list: T[]): Generator<undefined, T[]> {
  let runs: T[][] = []
  for (let i = 0; i < list.length; i += 1000) {
    runs.push(list.slice(i, i + 1000).sort((a, b) => collator.compare(a.name, b.name)))
    yield
  }
  while (runs.length > 1) {
    const next: T[][] = []
    for (let r = 0; r < runs.length; r += 2) {
      const [a, b] = [runs[r], runs[r + 1]]
      if (!b) { next.push(a); continue }
      const out: T[] = []
      for (let i = 0, k = 0; i < a.length || k < b.length;) {
        out.push(k >= b.length || (i < a.length && collator.compare(a[i].name, b[k].name) <= 0) ? a[i++] : b[k++])
        if (out.length % 1000 === 0) yield
      }
      next.push(out)
    }
    runs = next
  }
  return runs[0] ?? []
}

export class Queries {
  private lists = new ListCache(400_000, listedIn)

  /** Set by the server: locks and kids-profile ratings */
  parental!: Parental
  /** Set by the server: channels of a guide whose times are off */
  shifts?: GuideShifts

  constructor (private app: App, readonly catalog: Catalog, private joins: Joins, private lineup: Lineup) {}

  private get db () { return this.app.db }

  // ---------------------------------------------------------------- guide matching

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
  private * lookUpGuides (g: NonNullable<Queries['guides']>): Generator<undefined, void> {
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
    return new Set(this.channelsByIds([...this.pins().keys()])
      .map((c) => c.sourceId + '|' + baseName(givenName(c)))).size
  }

  /** The guide of a channel, given with its versions: its own, else the first that one of them has */
  guideOf (channelIds: string[]) {
    return this.withGuide(this.channelsByIds(channelIds)).find((c) => c.epgKey)?.epgKey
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
  private giveGuide (channels: Channel[]): Channel[] {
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

  // ---------------------------------------------------------------- per-user bits

  // (which channels are hidden and which version plays first is the server's: data/lineup.ts)
  private hiddenSet () { return this.lineup.hidden }
  private firstSet () { return this.lineup.first }

  chanPrefs () { return this.lineup.channels() }

  // ---------------------------------------------------------------- Settings → Channels

  /**
   * Every channel the viewer has, hidden ones too: a row for each, as the guide has them, with its versions and
   * what was chosen for it by hand
   */
  private managed (viewer: Viewer): Promise<ManagedChannel[]> {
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
      await this.guidesFirst()
      const on = new Set(this.catalog.enabledIds())
      let list: Channel[] = []
      for (const r of this.db.stmt(
        `SELECT ${CHANNEL_COLS} FROM channels`
      ).iterate() as Iterable<Record<string, unknown>>) {
        if (on.has(r.source_id as string)) list.push(toChannel(r))
      }
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list.sort((a, b) => (a.num ?? 1e9) - (b.num ?? 1e9) || collator.compare(a.name, b.name))
      const first = this.firstSet()
      const hidden = this.hiddenSet()
      const pins = this.pins()
      const shifts = this.shifts?.all()
      const names = on.size > 1 ? this.sourceNames() : undefined
      const rows: ChannelWithVariants[] = p.combineVariants
        ? mergeVariants(this.giveGuide(list), p.qualityPref, first, this.joins.key)
        : this.giveGuide(list)
      // Where a version that was taken out came from: the channel that still has the others of its name
      const homes = new Map<string, ChannelWithVariants>()
      if (this.joins.any) {
        for (const c of rows) {
          if (!this.joins.alone(c)) for (const v of c.variants ?? [c]) homes.set(versionKey(v), c)
        }
      }
      const kept = this.readArchives().own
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
            ? { archive: this.withArchive(c).id, archiveBy: ids.some((id) => chosen.has(id)) ? 'hand' : 'auto' }
            : {}),
          ...(joined ? { joined } : {}),
          ...(alone ? { alone } : {}),
          ...(home ? { home: { ids: (home.variants ?? [home]).map((v) => v.id), name: home.name } } : {}),
        }
      })
    })
  }

  /** Those of them that are called `q`, of one kind, so many at most: for Settings → Channels */
  async manage (viewer: Viewer, q: string, show: ManagedFilter, limit: number): Promise<ManagedChannels> {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const all = await this.managed(viewer)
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
  async managedOf (viewer: Viewer, channelId: string): Promise<ManagedChannel | undefined> {
    const row = (await this.managed(viewer)).find((c) => c.ids.includes(channelId))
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

  recentChannelIds (userId: string, limit = 40): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const p of this.db.stmt(
      "SELECT group_id FROM plays WHERE user_id = ? AND kind IN ('live', 'catchup') ORDER BY started DESC"
    ).iterate(userId) as Iterable<{ group_id: string }>) {
      if (!seen.has(p.group_id)) {
        seen.add(p.group_id)
        out.push(p.group_id)
        if (out.length >= limit) break
      }
    }
    return out
  }

  // ---------------------------------------------------------------- groups

  private sourceNames () { return new Map(this.catalog.all().map((s) => [s.id, s.name])) }

  /** What is popular and new, of what there is here: each title's copies (data/picks.ts; set once that exists) */
  picked?: (kind: 'movie' | 'series', list?: string) => string[][]
  /** TMDB's lists there is anything of: a row of Discover each, and a genre is a group as well */
  pickLists?: (kind: 'movie' | 'series') => string[]
  /** The titles of the group a key of that kind names: `picks`, or `picks:` and a list */
  private pickedBy (kind: 'movie' | 'series', groupKey: string): string[][] {
    const list = groupKey === PICKS ? undefined : groupKey.slice(PICKS.length + 1)
    const picked = this.picked?.(kind, list) ?? []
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
  async discover (viewer: Viewer, kind: 'movie' | 'series'): Promise<DiscoverRow<Movie | Series>[]> {
    const names = new Set(this.pickLists?.(kind) ?? [])
    if (!names.size) return []
    const rows: DiscoverRow<Movie | Series>[] = []
    const shown = new Set<string>()
    const row = async (key: string, name: string, fewest: number, once = false) => {
      let items = await this.vodFor(viewer, kind, key)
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
    for (const g of this.groupsFor(viewer, kind)) {
      if (g.heading || g.locked || !isCategoryKey(g.key)) continue
      if (isOwnSource(this.group(g.key)?.source_id ?? '')) await row(g.key, g.name, 1)
    }
    for (const [id, name] of GENRES[kind]) if (names.has(`genre:${id}`)) await row(`${PICKS}:genre:${id}`, name, FEWEST)
    return rows
  }

  /** The groups an admin made (data/myGroups.ts), as the group list has them */
  private myGroups (kind: ItemKind) {
    const table = kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series'
    return this.db.all<{ id: string, name: string, count: number }>(
      `SELECT g.id, g.name,
        (SELECT COUNT(*) FROM guide_group_items i JOIN ${table} x ON x.id = i.item_id WHERE i.group_id = g.id) AS count
      FROM guide_groups g WHERE g.kind = ? ORDER BY g.sort, g.rowid`,
      kind
    )
  }

  /** Which of them each channel, movie or show is in, by the groups' keys: for what other apps are given */
  customGroupsOf (kind: ItemKind): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const r of this.db.all<{ group_id: string, item_id: string }>(
      `SELECT i.group_id, i.item_id FROM guide_group_items i JOIN guide_groups g ON g.id = i.group_id
      WHERE g.kind = ? ORDER BY g.sort, g.rowid`, kind
    )) out.set(r.item_id, [...(out.get(r.item_id) ?? []), MY_GROUP + r.group_id])
    return out
  }

  /** What is in one of them, in the order it was put there */
  private myItems (groupKey: string): string[] {
    return this.db.all<{ item_id: string }>(
      'SELECT item_id FROM guide_group_items WHERE group_id = ? ORDER BY added, rowid',
      groupKey.slice(MY_GROUP.length)
    ).map((r) => r.item_id)
  }

  /**
   * The groups there are, as the group lists have them. `plain`: as other apps are offered them, each under the
   * name its provider gave it, whatever the setting that lists them by their tags. `all_`: with those an admin
   * left out of the lineup, marked `hidden`, for the IPTV Manager.
   *
   * The number beside a group is how many lines its list has for whoever asks (`counts`): a provider's own count has
   * every HD and SD copy in it, what is hidden, and what a kids profile never sees.
   */
  groupsFor (viewer: Viewer, kind: ItemKind, plain = false, all_ = false): GroupEntry[] {
    const sources = this.catalog.all().filter((s) => s.enabled)
    const multi = sources.length > 1
    const hideAdult = viewer.prefs.hideAdult || viewer.kids
    const names = this.sourceNames()
    const all: Group[] = []
    for (const s of sources) {
      const gs = this.db.all(
        'SELECT * FROM groups WHERE source_id = ? AND kind = ? AND count > 0 ORDER BY sort',
        s.id, kind
      ).map(toGroup)
      // (each source's groups in the order somebody put them in)
      const left = this.lineup.hiddenGroups
      all.push(...this.inOrder('groups:' + kind, gs.filter((g) =>
        !(hideAdult && ADULT.test(g.name)) && (all_ || !left.has(g.id)))))
    }
    // (other apps make lines of their own: what they are given is counted as it is)
    const counted = !plain || all_
    const counts = counted ? this.counts(viewer, kind) : undefined
    if (counts) for (const g of all) g.count = counts.groups.get(g.id) ?? 0
    const listed = (key: string) => (kind === 'live'
      ? this.buildChannels(viewer, key, 'provider') : this.buildVod(viewer, kind, key, 'provider')).length
    const favCount = this.db.get('SELECT 1 FROM favorites WHERE user_id = ? AND kind = ? LIMIT 1', viewer.id, kind)
      ? listed('fav') : 0
    const total = counts ? counts.all : all.reduce((n, g) => n + g.count, 0)
    const out: GroupEntry[] = []
    const fresh = kind === 'series' ? this.buildVod(viewer, 'series', 'new', 'provider').length : 0
    if (fresh) out.push({ key: 'new', name: 'New episodes', count: fresh, icon: 'bell' })
    if (favCount) out.push({ key: 'fav', name: 'Favourites', count: favCount, icon: 'star' })
    if (kind !== 'live') {
      // (what is recommended is no group of this list: it is rows on Home and of Movies and Series, browsed)
      const table = kind === 'movie' ? 'movies' : 'series'
      if (this.db.get(`SELECT 1 FROM ${table} WHERE added > 0 LIMIT 1`)) {
        out.push({ key: 'recent', name: 'Recently added', icon: 'plus' })
      }
    }
    if (kind === 'live') {
      const recent = this.recentChannelIds(viewer.id).length ? listed('recent') : 0
      if (recent) out.push({ key: 'recent', name: 'Recently watched', count: recent, icon: 'clock' })
    }
    // Movies and series: your own media (library folders, Plex, Jellyfin, Emby) has its groups first
    const own = kind === 'live' ? [] : all.filter((g) => isOwnSource(g.sourceId))
    if (all.length) out.push({ key: 'all', name: kind === 'live' ? 'All channels' : 'All', count: total, icon: 'list' })
    const entry = (g: Group): GroupEntry => ({
      key: g.id,
      name: g.name,
      count: g.count,
      sourceName: multi ? names.get(g.sourceId) : undefined,
      ...(this.parental.groupLocked(g.id) ? { locked: true } : {}),
      ...(this.lineup.hiddenGroups.has(g.id) ? { hidden: true } : {}),
    })
    // The groups an admin made: under a heading of their own, like the library's and each source's after it, so
    // that the list says what is whose and each part can be folded away
    const mine = this.inOrder('groups:' + kind, this.myGroups(kind).map((g) => {
      const id = MY_GROUP + g.id
      return { ...g, id, count: g.count && counted ? listed(id) : g.count }
    }))
    out.push(
      { key: 'h:my', name: 'Custom groups', heading: true },
      ...mine.map((g): GroupEntry => ({ key: g.id, name: g.name, count: g.count, icon: 'folder' }))
    )
    if (own.length) out.push({ key: 'h:own', name: 'Your library', heading: true }, ...own.map(entry))
    const rest = all.filter((g) => !own.includes(g))
    // Each source has its groups under its own name: said once there, it needn't be on every group. With
    // more than one, each IPTV provider's begin with an "All" of its own (the list shows it as just that,
    // under the name; elsewhere it needs the name).
    const places = sources.filter((s) => rest.some((g) => g.sourceId === s.id))
    for (const s of places) {
      const groups = rest.filter((g) => g.sourceId === s.id)
      out.push({ key: 'h:' + s.id, name: s.name, heading: true })
      if (multi && isProvider(s)) {
        const count = counts ? counts.sources.get(s.id) ?? 0 : groups.reduce((n, g) => n + g.count, 0)
        out.push({ key: ALL_OF + s.id, name: `All from ${s.name}`, count, icon: 'list' })
      }
      if (plain || !this.app.settings.groupTags) { out.push(...groups.map(entry)); continue }
      // Groups a provider tagged alike ("US| NEWS", "US| SPORTS") are listed together under their tag, each
      // without it. A tag only one group has says nothing, and that group stays as it is.
      const tagged = new Map<string, { g: Group, rest: string }[]>()
      for (const g of groups) {
        const t = tagOf(g.name)
        if (t) tagged.set(t.tag, [...(tagged.get(t.tag) ?? []), { g, rest: t.rest }])
      }
      for (const [tag, list] of tagged) if (list.length < 2) tagged.delete(tag)
      const under = new Set([...tagged.values()].flat().map((x) => x.g))
      const others = groups.filter((g) => !under.has(g)).map(entry)
      // (with nothing tagged alike the list is as it was)
      if (!tagged.size) { out.push(...others); continue }
      const heading = (key: string, name: string): GroupEntry =>
        ({ key: `h:${s.id}:${key}`, name, heading: true, sub: true })
      for (const [tag, list] of tagged) {
        out.push(heading('tag:' + tag, tag))
        out.push(...list.map(({ g, rest: name }): GroupEntry => ({
          ...entry(g), name, sourceName: multi ? `${names.get(g.sourceId)} · ${tag}` : tag,
        })))
      }
      // What has no tag, or one of its own, comes last, under a heading too: it folds away like the others.
      // All of them are under the provider's own heading, and go when that is folded away.
      if (others.length) out.push(heading('rest', 'Other groups'), ...others)
    }
    return out
  }

  /** The numbers beside the groups, the latest few: profiles with the same settings share them */
  private counted = new Map<string, Counts>()
  private counting = new Map<string, Promise<void>>()

  private countsKey (viewer: Viewer, kind: ItemKind) {
    return (kind === 'live' ? this.channelsKey(viewer, 'counts') : this.vodKey(viewer, kind, 'counts'))!
  }

  /**
   * How many lines the lists of the groups have, by the rules of `buildChannels` and `buildVod`, in one walk through
   * what there is: without putting a single list together. Kept until something it was counted from changes.
   */
  private counts (viewer: Viewer, kind: ItemKind): Counts {
    const key = this.countsKey(viewer, kind)
    const hit = this.counted.get(key)
    if (hit) return hit
    const walk = kind === 'live' ? this.countChannels(viewer) : this.countVod(viewer, kind)
    let step = walk.next()
    while (!step.done) step = walk.next()
    return this.keepCounts(key, step.value)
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
  countFirst (viewer: Viewer, kind: ItemKind): Promise<void> {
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

  /** The rows of a table, some at a time, with a moment for others between them */
  private * rowsOf (table: string, cols: string, take: (r: Record<string, unknown>) => void) {
    let last = 0
    const st = this.db.stmt(`SELECT rowid AS at, ${cols} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 1000`)
    for (;;) {
      const rows = st.all(last) as Record<string, unknown>[]
      for (const r of rows) take(r)
      if (rows.length < 1000) return
      last = Number(rows[rows.length - 1].at)
      yield
    }
  }

  /** What a viewer sees of what is in a group: nothing, or where it is listed */
  private placeFor (viewer: Viewer, kind: ItemKind, sourceId: string, group: string): Place | undefined {
    const adult = (viewer.prefs.hideAdult || viewer.kids) && ADULT.test(group)
    if (viewer.kids && adult) return undefined
    const id = this.groupId(kind, { sourceId, group })
    return { group: id, source: sourceId, spans: !adult && !this.lineup.hiddenGroups.has(id) }
  }

  private * countChannels (viewer: Viewer): Generator<undefined, Counts> {
    const p = viewer.prefs
    const on = new Set(this.catalog.enabledIds())
    const lines = new Counted<string>(() => new Set<string>(), on.size > 1)
    const hidden = p.showHidden ? new Set<string>() : this.hiddenSet()
    // What was merged by hand has a guide when any of it has, wherever that is listed
    const byHand = p.combineVariants && p.hideNoGuide && this.joins.any
    const without: [string, Place][] = []
    const guided = new Set<string>()
    // (only where channels without a guide are left out does it matter which have one)
    yield * this.rowsOf('channels', p.hideNoGuide ? CHANNEL_COLS : 'id, source_id, name, grp', (r) => {
      const c = { id: r.id as string, sourceId: r.source_id as string, name: r.name as string }
      if (!on.has(c.sourceId) || hidden.has(c.id)) return
      const place = this.placeFor(viewer, 'live', c.sourceId, (r.grp as string | null) ?? '')
      if (!place) return
      const line = p.combineVariants ? this.joins.key(c) : c.id
      const joined = byHand && !!this.joins.joined(c)
      if (!p.hideNoGuide || this.withGuide([toChannel(r)])[0].epgKey) {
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
    const levels = viewer.kids ? this.parental.levels() : undefined
    const { byId, alone } = this.tmdbIndex(kind)
    type Light = { id: string, source_id: string, name: string, year: string | null, grp: string | null }
    const count = (r: Light) => {
      const group = r.grp ?? ''
      const place = this.placeFor(viewer, kind, r.source_id, group)
      if (!place || !this.kidsOk(viewer, { id: r.id, group }, levels)) return
      // (one of your own folders goes by what TMDB calls it)
      const x = this.matched({ id: r.id, sourceId: r.source_id, name: r.name, year: r.year ?? undefined } as Movie)
      lines.add({ id: r.id, key: vodKey(x.name, x.year), tmdb: byId.get(r.id), alone: alone.has(r.id) }, place)
    }
    // (your own come first in the lists, and which copy comes first may say which year a title is of)
    const later: Light[] = []
    const own = [...on].some(isOwnSource)
    yield * this.rowsOf(kind === 'movie' ? 'movies' : 'series', 'id, source_id, name, year, grp', (r) => {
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

  /** The source an "All from this provider" key names, if it is one of those (and the source is on) */
  private allOf (groupKey: string): string | undefined {
    if (!groupKey.startsWith(ALL_OF)) return undefined
    const id = groupKey.slice(ALL_OF.length)
    return this.catalog.enabledIds().includes(id) ? id : undefined
  }

  /** Group ids are `${sourceId}:${kind}:${name}`, and source ids may contain ':' (libraries), so look them up */
  private group (key: string) {
    return this.db.get<{ source_id: string, name: string }>('SELECT source_id, name FROM groups WHERE id = ?', key)
  }

  /** The group a channel is in (for "go to now playing") */
  groupKeyOf (ch: Channel) {
    return this.db.get<{ id: string }>(
      "SELECT id FROM groups WHERE source_id = ? AND kind = 'live' AND name = ?",
      ch.sourceId, ch.group
    )?.id
      ?? 'all'
  }

  // ---------------------------------------------------------------- channels

  channel (id: string): Channel | undefined {
    const r = this.db.get(`SELECT ${CHANNEL_COLS} FROM channels WHERE id = ?`, id)
    return r ? this.offerArchive(this.withGuide([toChannel(r)]))[0] : undefined
  }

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
    const hidden = this.hiddenSet()
    const list = this.channelsByIds(ids).filter((c) => c.id === ch.id || (on.includes(c.sourceId)
      && (p.showHidden || !hidden.has(c.id)) && !((p.hideAdult || viewer.kids) && ADULT.test(c.group))))
    const [row] = mergeVariants(this.withGuide(list), p.qualityPref, this.firstSet(), this.joins.key)
    // (which of them keep what was shown, and the one that is played from unless another is asked for)
    const from = this.withArchive(ch).id
    return (row.variants ?? [ch]).map((v) => {
      const days = this.readArchives().own.has(v.id) ? archiveDays(v) : 0
      return days ? copyRow(v, { keeps: days, ...(v.id === from ? { keepsFirst: true } : {}) }) : v
    })
  }

  /** Who has an archive, and of what the versions of a channel have in common: all that have one, the longest first */
  private archives = { v: '', own: new Set<string>(), of: new Map<string, Channel[]>() }
  private readArchives () {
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
  private offerArchive (channels: Channel[]): Channel[] {
    return channels.map((c) => {
      const days = archiveDays(c) ? 0 : archiveDays(this.withArchive(c))
      return days ? copyRow(c, { archiveDays: days }) : c
    })
  }

  channelsByIds (ids: string[]): Channel[] {
    const out: Channel[] = []
    const st = this.db.stmt(`SELECT ${CHANNEL_COLS} FROM channels WHERE id = ?`)
    for (const id of ids) { const r = st.get(id); if (r) out.push(toChannel(r as Record<string, unknown>)) }
    return out
  }

  channelsFor (viewer: Viewer, groupKey: string, sort: 'provider' | 'name' = 'provider'): Promise<Channel[]> {
    const key = this.channelsKey(viewer, groupKey, sort)
    if (!key) return Promise.resolve(this.parental.markChannels(this.buildChannels(viewer, groupKey, sort)))
    return this.lists.get(key, async () => {
      await this.guidesFirst()
      return paced(this.makeChannels(viewer, groupKey, sort))
    }).then((l) => this.parental.markChannels(l))
  }

  /**
   * What a group's list of channels is kept under: everything it is made from. None for the lists that are a
   * profile's own or change as it watches (favourites, recently watched, its own groups), which are made each time.
   *
   * Not who asks: the lineup is the server's, so profiles with the same settings share a list. So whatever a list
   * leaves out for somebody (a kids profile, adult content hidden) must be in here, or somebody else gets that one
   * too (listKeys.test.mjs). As JSON, since a group's key comes from whoever asks and may have anything in it.
   */
  channelsKey (viewer: Viewer, groupKey: string, sort: 'provider' | 'name' = 'provider'): string | undefined {
    const p = viewer.prefs
    const own = groupKey === 'fav' || groupKey === 'recent' || groupKey === 'usual' || groupKey.startsWith(MY_GROUP)
    if (own) return undefined
    return JSON.stringify([
      'ch',
      groupKey,
      sort,
      this.app.v('channels', 'chanPrefs', 'epg', 'pins'),
      p.showHidden,
      p.combineVariants,
      p.qualityPref,
      p.hideNoGuide,
      p.hideAdult,
      viewer.kids,
      this.catalog.enabledIds(),
    ])
  }

  /** The order a list was put in: the server's (data/lineup.ts), but a profile's own for its Favourites */
  private orderOf (list: string, userId?: string) {
    if (list !== 'fav') return this.lineup.order(list)
    return new Map(this.db.all<{ item_id: string, sort: number }>(
      "SELECT item_id, sort FROM list_order WHERE user_id = ? AND list = 'fav'", userId ?? ''
    ).map((r) => [r.item_id, r.sort]))
  }

  /** A list in the order it was put in. What was never placed stays behind the rest, in the order it has. */
  private inOrder<T extends { id: string }> (list: string, items: T[], userId?: string): T[] {
    const order = this.orderOf(list, userId)
    if (!order.size) return items
    const place = new Map(items.map((x, i) => [x, i]))
    return [...items].sort((a, b) =>
      (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9) || place.get(a)! - place.get(b)!)
  }

  /** A group's id, from what is in it: `${sourceId}:${kind}:${name}` */
  private groupId = (kind: ItemKind, x: { sourceId: string, group: string }) => `${x.sourceId}:${kind}:${x.group}`

  /** Without what is in a group an admin left out of the lineup (lists that span groups, and searches) */
  private shownGroups<T extends { sourceId: string, group: string }> (kind: ItemKind, list: T[]): T[] {
    const out = this.lineup.hiddenGroups
    return out.size ? list.filter((x) => !out.has(this.groupId(kind, x))) : list
  }

  /**
   * Every channel as the lineup has them: group by group in the order of the groups, and in each the order its
   * channels were put in. What nobody placed is as its provider has it.
   */
  private lineupOrder (list: Channel[]): Channel[] {
    const groups = this.lineup.order('groups:live')
    const within = new Map<string, Map<string, number>>()
    for (const key of this.lineup.ordered()) if (!key.startsWith('groups:')) within.set(key, this.lineup.order(key))
    if (!groups.size && !within.size) return list
    const place = new Map(list.map((c, i) => [c, i]))
    const at = (c: Channel) => {
      const id = this.groupId('live', c)
      return [groups.get(id) ?? 1e9, within.get(id)?.get(c.id) ?? 1e9, place.get(c)!]
    }
    const places = new Map(list.map((c) => [c, at(c)]))
    return [...list].sort((a, b) => {
      const [x, y] = [places.get(a)!, places.get(b)!]
      // (only among the channels of one group does their own order count)
      return x[0] - y[0] || (this.groupId('live', a) === this.groupId('live', b) ? x[1] - y[1] : 0) || x[2] - y[2]
    })
  }

  private buildChannels (viewer: Viewer, groupKey: string, sort: 'provider' | 'name'): Channel[] {
    return atOnce(this.makeChannels(viewer, groupKey, sort))
  }

  /** (in steps, for the lists of everything: see `paced`) */
  private * makeChannels (
    viewer: Viewer, groupKey: string, sort: 'provider' | 'name'
  ): Generator<undefined, Channel[]> {
    const ids = new Set(this.catalog.enabledIds())
    const p = viewer.prefs
    let list: Channel[]
    if (groupKey === 'fav') {
      const favs = this.db.all<{ item_id: string }>(
        "SELECT item_id FROM favorites WHERE user_id = ? AND kind = 'live'",
        viewer.id
      ).map((r) => r.item_id)
      list = this.channelsByIds(favs).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'recent') {
      list = this.channelsByIds(this.recentChannelIds(viewer.id)).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'usual') {
      // What is usually on at about this time (core/src/lib/usual.ts): Home's first row of channels
      const plays = this.db.all<{ id: string, started: number, seconds: number }>(
        "SELECT group_id id, started, seconds FROM plays WHERE user_id = ? AND kind IN ('live', 'catchup') AND started > ?",
        viewer.id, Date.now() - USUAL_FROM
      )
      list = this.channelsByIds(usualAt(plays, Date.now())).filter((c) => ids.has(c.sourceId))
    } else if (groupKey.startsWith(MY_GROUP)) {
      list = this.channelsByIds(this.myItems(groupKey)).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'all') {
      const all: Channel[] = []
      yield * this.rowsOf('channels', CHANNEL_COLS, (r) => {
        if (ids.has(r.source_id as string)) all.push(toChannel(r))
      })
      list = all
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list = this.shownGroups('live', list)
    } else if (this.allOf(groupKey)) {
      list = this.db.all(
        `SELECT ${CHANNEL_COLS} FROM channels WHERE source_id = ?`,
        this.allOf(groupKey)!
      ).map(toChannel)
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list = this.shownGroups('live', list)
    } else {
      const g = this.group(groupKey)
      list = g
        ? this.db.all(
          `SELECT ${CHANNEL_COLS} FROM channels WHERE source_id = ? AND grp = ?`,
          g.source_id, g.name
        ).map(toChannel)
        : []
    }
    // (nothing for adults on a kids profile, whichever list it is in: an admin's own group may have some)
    if (viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
    const hidden = this.hiddenSet()
    if (!p.showHidden) list = list.filter((c) => !hidden.has(c.id))
    const byNum = (a: Channel, b: Channel) => (a.num ?? 1e9) - (b.num ?? 1e9) || collator.compare(a.name, b.name)
    if (groupKey === 'fav') {
      list.sort(byNum)
    } else if (groupKey.startsWith(MY_GROUP)) {
      // (in the order somebody put them there, unless names were asked for)
      if (sort === 'name') list.sort((a, b) => collator.compare(a.name, b.name))
    } else if (groupKey !== 'recent') list.sort(sort === 'name' ? (a, b) => collator.compare(a.name, b.name) : byNum)
    // The order somebody put this list in goes before the provider's (what isn't in it comes after, as it was)
    if (groupKey !== 'recent' && (sort !== 'name' || groupKey === 'fav')) {
      // (every channel there is: group by group, as the lineup has them)
      if (groupKey === 'all' || this.allOf(groupKey)) list = this.lineupOrder(list)
      list = this.inOrder(groupKey, list, viewer.id)
    }
    yield
    if (p.combineVariants && this.joins.any) {
      // What was joined by hand may be listed elsewhere (another group, another provider): it is of the row all
      // the same, so the row has every version wherever one of them is listed
      list = [...list, ...this.channelsByIds(this.joins.others(list)).filter((c) =>
        ids.has(c.sourceId) && (p.showHidden || !hidden.has(c.id))
          && !((p.hideAdult || viewer.kids) && ADULT.test(c.group)))]
    }
    let out = this.giveGuide(list)
    yield
    if (p.combineVariants) out = mergeVariants(out, p.qualityPref, this.firstSet(), this.joins.key)
    yield
    if (p.hideNoGuide) out = out.filter((c) => c.epgKey)
    return this.offerArchive(out)
  }

  // ---------------------------------------------------------------- movies & series

  movie (id: string): Movie | undefined {
    const r = this.db.get(`SELECT ${MOVIE_COLS} FROM movies WHERE id = ?`, id)
    return r ? toMovie(r) : undefined
  }
  series (id: string): Series | undefined {
    const r = this.db.get(`SELECT ${SERIES_COLS} FROM series WHERE id = ?`, id)
    return r ? toSeries(r) : undefined
  }
  episode (id: string): Episode | undefined {
    const r = this.db.get(`SELECT ${EPISODE_COLS} FROM episodes WHERE id = ?`, id)
    return r ? toEpisode(r) : undefined
  }
  episodes (seriesKey: string): Episode[] {
    return this.db.all(
      `SELECT ${EPISODE_COLS} FROM episodes WHERE series_key = ? ORDER BY season, episode`,
      seriesKey
    ).map(toEpisode)
  }

  /** Episodes of favourite series that are new to somebody, by series (set by the server) */
  newEpisodes: (userId: string) => Map<string, { season: number, episode: number }[]> = () => new Map()

  vodFor (
    viewer: Viewer,
    kind: 'movie' | 'series',
    groupKey: string,
    sort: 'provider' | 'name' | 'added' = 'provider'
  ): Promise<(Movie | Series)[]> {
    const key = this.vodKey(viewer, kind, groupKey, sort)
    if (!key) {
      return (async () => {
        if (isPicks(groupKey)) await this.titlesFirst?.()
        return this.parental.markVod(kind, this.buildVod(viewer, kind, groupKey, sort))
      })()
    }
    return this.lists.get(key, () => paced(this.makeVod(viewer, kind, groupKey, sort)))
      .then((l) => this.parental.markVod(kind, l))
  }

  /** What a list of titles is kept under, as `channelsKey`. None for a profile's own lists and what is new to it. */
  vodKey (
    viewer: Viewer,
    kind: 'movie' | 'series',
    groupKey: string,
    sort: 'provider' | 'name' | 'added' = 'provider'
  ): string | undefined {
    const own = groupKey === 'fav' || groupKey === 'new' || isPicks(groupKey) || groupKey.startsWith(MY_GROUP)
    if (own) return undefined
    const p = viewer.prefs
    return JSON.stringify([
      kind,
      groupKey,
      sort,
      this.app.v(kind === 'movie' ? 'movies' : 'series', 'matches', ...(viewer.kids ? ['art'] : [])),
      p.combineVariants,
      p.qualityPref,
      p.lang,
      p.hideAdult,
      viewer.kids,
      viewer.maxRating,
      viewer.allowUnrated,
      this.catalog.enabledIds(),
    ])
  }

  /**
   * A title from your own folders shows as TMDB matched it (by hand or automatically): its proper
   * title and year, and TMDB's poster when the folder has none of its own. Plex, Jellyfin, Emby and
   * IPTV titles keep their own names.
   */
  private matched<T extends Movie | Series> (x: T): T {
    if (!x.sourceId.startsWith('lib:')) return x
    const a = this.db.docs<Art>('art').get(x.id)
    if (!a || a.manual === 'none' || !a.tmdbId) return x
    return { ...x, name: a.title || x.name, year: a.year || x.year, poster: x.poster || a.poster }
  }

  /** These titles, in this order, as a list has them: by the rules of every list (locks, kids, what was left out) */
  titlesOf (viewer: Viewer, kind: 'movie' | 'series', ids: string[]): (Movie | Series)[] {
    return this.parental.markVod(kind, this.buildVod(viewer, kind, 'ids', 'provider', ids))
  }

  /** What finds titles by their names, made ready a little at a time (set by the server: Meta.titlesFirst) */
  titlesFirst?: () => Promise<void>

  private buildVod (...of: Parameters<Queries['makeVod']>): (Movie | Series)[] { return atOnce(this.makeVod(...of)) }

  /** (in steps, for the lists of everything: see `paced`) */
  private * makeVod (
    viewer: Viewer,
    kind: 'movie' | 'series',
    groupKey: string,
    sort: 'provider' | 'name' | 'added',
    /** Not a group: these titles */
    given?: string[]
  ): Generator<undefined, (Movie | Series)[]> {
    const table = kind === 'movie' ? 'movies' : 'series'
    const cols = kind === 'movie' ? MOVIE_COLS : SERIES_COLS
    const rowMap = kind === 'movie' ? toMovie : toSeries
    const map = (r: Record<string, unknown>) => this.matched(rowMap(r))
    const ids = new Set(this.catalog.enabledIds())
    const p = viewer.prefs
    setPreferredLang(p.lang || 'en')
    let list: (Movie | Series)[]
    if (given || groupKey === 'fav' || groupKey === 'new' || isPicks(groupKey) || groupKey.startsWith(MY_GROUP)) {
      const news = kind === 'series'
        ? this.newEpisodes(viewer.id)
        : new Map<string, { season: number, episode: number }[]>()
      const favs = given ?? (groupKey === 'new' ? [...news.keys()]
        : groupKey.startsWith(MY_GROUP) ? this.myItems(groupKey)
        // (every copy of each title, the titles in TMDB's order: copies are made one below, where that is wanted)
        : isPicks(groupKey) ? this.pickedBy(kind, groupKey).flat()
        : this.db.all<{ item_id: string }>(
          'SELECT item_id FROM favorites WHERE user_id = ? AND kind = ? ORDER BY added DESC',
          viewer.id, kind
        ).map((r) => r.item_id))
      const st = this.db.stmt(`SELECT ${cols} FROM ${table} WHERE id = ?`)
      list = favs.map((id) => st.get(id))
        .filter(Boolean)
        .map((r) => map(r as Record<string, unknown>))
        .filter((x) => ids.has(x.sourceId))
      for (const x of list) {
        const eps = news.get(x.id)
        if (eps) (x as Series).fresh = { count: eps.length, ...eps[eps.length - 1] }
      }
    } else if (groupKey === 'recent') {
      list = []
      for (const r of this.db.stmt(
        `SELECT ${cols} FROM ${table} WHERE added > 0 ORDER BY added DESC`
      ).iterate() as Iterable<Record<string, unknown>>) {
        if (ids.has(r.source_id as string)) {
          const x = map(r)
          if ((p.hideAdult || viewer.kids) && ADULT.test(x.group)) continue
          if (this.lineup.hiddenGroups.has(this.groupId(kind, x))) continue
          if (this.kidsOk(viewer, x)) { list.push(x); if (list.length >= 300) break }
        }
      }
      return this.asTitles(viewer, kind, list)
    } else if (groupKey === 'all') {
      const all: (Movie | Series)[] = []
      yield * this.rowsOf(table, cols, (r) => { if (ids.has(r.source_id as string)) all.push(map(r)) })
      list = all
      // All: your own titles first (sorting by name or date mixes them in as usual)
      if (sort === 'provider') {
        const a = list.filter((x) => isOwnSource(x.sourceId))
        if (a.length) list = [...a, ...list.filter((x) => !isOwnSource(x.sourceId))]
      }
    } else if (this.allOf(groupKey)) {
      list = this.db.all(`SELECT ${cols} FROM ${table} WHERE source_id = ?`, this.allOf(groupKey)!).map(map)
    } else {
      const g = this.group(groupKey)
      list = g
        ? this.db.all(`SELECT ${cols} FROM ${table} WHERE source_id = ? AND grp = ?`, g.source_id, g.name).map(map)
        : []
    }
    // "Hide adult content" hides those categories; the lists that span categories leave their titles out too
    const spans = !!given || groupKey === 'all' || isPicks(groupKey) || !!this.allOf(groupKey)
    if (spans && (p.hideAdult || viewer.kids)) list = list.filter((x) => !ADULT.test(x.group))
    if (spans) list = this.shownGroups(kind, list)
    if (viewer.kids) {
      const levels = this.parental.levels()
      list = list.filter((x) => this.kidsOk(viewer, x, levels))
    }
    yield
    if (sort === 'name') list = yield * sortedByName(list)
    else if (sort === 'added') list.sort((a, b) => (b.added ?? 0) - (a.added ?? 0))
    yield
    this.tmdbIndex(kind)
    yield
    return this.asTitles(viewer, kind, list)
  }

  /**
   * TMDB matches by title id, and the titles per match (copies TMDB says are the same film or show). `alone`:
   * those somebody matched by themselves, which go by their match and not by what they are called.
   */
  private tmdb = new Map<string, {
    v: string, byId: Map<string, number>, byTmdb: Map<number, string[]>, alone: Set<string>
  }>()

  private tmdbIndex (kind: 'movie' | 'series') {
    const v = this.app.v('matches', kind === 'movie' ? 'movies' : 'series')
    const hit = this.tmdb.get(kind)
    if (hit?.v === v) return hit
    const byId = new Map<string, number>(), byTmdb = new Map<number, string[]>(), alone = new Set<string>()
    const table = kind === 'movie' ? 'movies' : 'series'
    for (const r of this.db.stmt(
      `SELECT a.id AS id, json_extract(a.data, '$.tmdbId') AS t, json_extract(a.data, '$.manual') AS m,
        json_extract(a.data, '$.alone') AS own
      FROM art a JOIN ${table} x ON x.id = a.id
      WHERE json_extract(a.data, '$.tmdbId') IS NOT NULL OR json_extract(a.data, '$.alone')`
    ).iterate() as Iterable<{ id: string, t: number | null, m: unknown, own: unknown }>) {
      if (r.own) alone.add(r.id)
      if (r.m === 'none' || !r.t) continue
      byId.set(r.id, r.t)
      const l = byTmdb.get(r.t); if (l) l.push(r.id); else byTmdb.set(r.t, [r.id])
    }
    const idx = { v, byId, byTmdb, alone }
    this.tmdb.set(kind, idx)
    return idx
  }

  private tmdbOf (kind: 'movie' | 'series') {
    const m = this.tmdbIndex(kind).byId
    return (x: { id: string }) => m.get(x.id)
  }

  private aloneOf (kind: 'movie' | 'series') {
    const own = this.tmdbIndex(kind).alone
    return (x: { id: string }) => own.has(x.id)
  }

  /** Copies of the same title made one card, as the lists show them */
  private asTitles<T extends Movie | Series> (viewer: Viewer, kind: 'movie' | 'series', list: T[]) {
    if (!viewer.prefs.combineVariants) return list
    return mergeVod(list, viewer.prefs.qualityPref, this.tmdbOf(kind), this.aloneOf(kind))
  }

  /** Every copy of this movie/show across enabled sources (this one included), best first. */
  private vodIndex = new Map<string, {
    v: string
    map: Map<string, { id: string, year?: string, sourceId: string }[]>
  }>()
  versionsOf<T extends Movie | Series> (viewer: Viewer, kind: 'movie' | 'series', item: T): T[] {
    const { title, year } = vodKey(item.name, item.year)
    if (!title) return [item]
    const table = kind === 'movie' ? 'movies' : 'series'
    const v = this.app.v(table)
    let idx = this.vodIndex.get(kind)
    if (!idx || idx.v !== v) {
      const map = new Map<string, { id: string, year?: string, sourceId: string }[]>()
      for (const r of this.db.stmt(
        `SELECT id, name, year, source_id FROM ${table}`
      ).iterate() as Iterable<{ id: string, name: string, year: string | null, source_id: string }>) {
        const k = vodKey(r.name, r.year ?? undefined)
        if (!k.title) continue
        const e = { id: r.id, year: k.year, sourceId: r.source_id }
        const l = map.get(k.title); if (l) l.push(e); else map.set(k.title, [e])
      }
      idx = { v, map }
      this.vodIndex.set(kind, idx)
    }
    const enabled = new Set(this.catalog.enabledIds())
    const tm = this.tmdbIndex(kind)
    // (one matched by itself is a title of its own: it goes by its match alone, and those of its name without it)
    const same = tm.alone.has(item.id) ? [] : (idx.map.get(title) ?? []).filter((e) =>
      enabled.has(e.sourceId) && !tm.alone.has(e.id)
      && (!e.year || !year || Math.abs(Number(e.year) - Number(year)) <= 1))
    // …and every copy TMDB matched to the same film or show as any of those, whatever its name
    const ids = new Set(same.map((e) => e.id))
    for (const id of [item.id, ...ids]) {
      const t = tm.byId.get(id)
      if (t) for (const other of tm.byTmdb.get(t) ?? []) ids.add(other)
    }
    ids.add(item.id)
    if (ids.size <= 1) return [item]
    const rows = [...ids].map((id) => (kind === 'movie' ? this.movie(id) : this.series(id)))
      .filter((x): x is T => !!x && enabled.has(x.sourceId))
      .map((x) => this.matched(x))
    if (rows.length <= 1) return [item]
    setPreferredLang(viewer.prefs.lang || 'en')
    return sortVersions(rows, viewer.prefs.qualityPref)
  }

  /** Kids profiles: no adult categories, and nothing rated above the profile's limit */
  kidsOk (viewer: Viewer, x: { id: string, group?: string }, levels?: Map<string, number>) {
    return !viewer.kids || this.parental.allowedForKids(x, viewer.maxRating, viewer.allowUnrated !== false, levels)
  }

  // ---------------------------------------------------------------- search

  private index = new Map<string, { v: string, rows: [string, string, string][] }>()
  private searchIndex (table: 'channels' | 'movies' | 'series') {
    const v = this.app.v(table)
    const hit = this.index.get(table)
    if (hit && hit.v === v) return hit.rows
    const rows: [string, string, string][] = []
    for (const r of this.db.stmt(
      `SELECT id, name, source_id FROM ${table}`
    ).iterate() as Iterable<{ id: string, name: string, source_id: string }>) {
      rows.push(this.namedRow(table, r))
    }
    this.index.set(table, { v, rows })
    return rows
  }

  private vocabulary: { v: string, words: Map<string, number> } | null = null
  /** Every word the names of channels and titles have, with how many of them have it: what a typo is put right by */
  private wordsThereAre () {
    const v = this.app.v('channels', 'movies', 'series')
    if (this.vocabulary?.v !== v) {
      const words = new Map<string, number>()
      for (const table of ['channels', 'movies', 'series'] as const) {
        for (const [, name] of this.searchIndex(table)) {
          for (const w of name.split(' ')) if (w.length > 2) words.set(w, (words.get(w) ?? 0) + 1)
        }
      }
      this.vocabulary = { v, words }
    }
    return this.vocabulary.words
  }

  /** The names of everything, made ready for a search a little at a time */
  private namesReady = new Map<string, Promise<void>>()
  async searchFirst () {
    for (const table of ['channels', 'movies', 'series'] as const) {
      const v = this.app.v(table)
      if (this.index.get(table)?.v === v) continue
      const key = table + v
      let run = this.namesReady.get(key)
      if (!run) {
        run = paced(this.readNames(table, v)).finally(() => this.namesReady.delete(key))
        this.namesReady.set(key, run)
      }
      await run
    }
  }
  private * readNames (table: 'channels' | 'movies' | 'series', v: string): Generator<undefined, void> {
    const rows: [string, string, string][] = []
    yield * this.rowsOf(table, 'id, name, source_id', (r) => rows.push(this.namedRow(table, r as never)))
    this.index.set(table, { v, rows })
  }
  private namedRow (table: string, r: { id: string, name: string, source_id: string }): [string, string, string] {
    // (a channel is found by what an admin called it as well)
    const named = table === 'channels' ? shownName({ id: r.id, sourceId: r.source_id, name: r.name }) : r.name
    return [r.id, fold(named !== r.name ? named + ' ' + r.name : r.name), r.source_id]
  }

  /**
   * Channels, movies and series by name: forgiving of how a number, an accent or an apostrophe was written, the
   * best answer first. When there is nothing at all, a word that is in no name is put right by the nearest that
   * is, and `meant` says what was searched for in its place (core/src/lib/searchWords.ts).
   */
  search (viewer: Viewer, q: string, limit = 60): {
    channels: Channel[], movies: Movie[], series: Series[], meant?: string
  } {
    const found = this.searchFor(viewer, q, limit)
    if (found.channels.length || found.movies.length || found.series.length) return found
    const words = fold(q).split(' ').filter(Boolean)
    const vocabulary = this.wordsThereAre()
    // (in any name, one way or another: also as two words of it that were typed as one)
    const known = (w: string) => (['movies', 'series', 'channels'] as const).some((table) =>
      this.searchIndex(table).some(([, name]) => hasWords(name, [w])))
    const right = words.length <= MOST_WORDS ? meant(words, known, vocabulary) : undefined
    if (!right) return found
    const again = this.searchFor(viewer, right.join(' '), limit)
    const any = again.channels.length || again.movies.length || again.series.length
    return any ? { ...again, meant: right.join(' ') } : found
  }

  private searchFor (viewer: Viewer, q: string, limit: number) {
    const s = fold(q)
    if (s.length < 2) return { channels: [], movies: [], series: [] }
    const ids = new Set(this.catalog.enabledIds())
    const words = s.split(' ')
    const hidden = viewer.prefs.showHidden ? new Set<string>() : this.hiddenSet()
    // (what somebody may not see is left out before it is cut to so many, or nothing at all might be left)
    const find = <T>(table: 'channels' | 'movies' | 'series', load: (id: string) => T | undefined, ok: (x: T) =>
    boolean) => {
      // The names first, which costs little, and the best of them before the rest; then as many as are wanted
      // of those somebody may see
      const named: { id: string, at: number }[] = []
      for (const [id, name, sid] of this.searchIndex(table)) {
        if (ids.has(sid) && !hidden.has(id) && hasWords(name, words)) named.push({ id, at: rank(name, s, words) })
      }
      named.sort((a, b) => a.at - b.at)
      const hits: T[] = []
      for (const { id } of named) {
        const x = load(id)
        if (!x || !ok(x)) continue
        hits.push(x)
        if (hits.length >= limit) break
      }
      return hits
    }
    const p = viewer.prefs
    setPreferredLang(p.lang || 'en')
    // the same rules as the lists: kids profiles and "hide adult" leave out adult categories, and kids
    // profiles anything rated above their limit; locked things show with a lock
    const hideAdult = p.hideAdult || viewer.kids
    const levels = viewer.kids ? this.parental.levels() : undefined
    const out = this.lineup.hiddenGroups
    const may = (kind: 'movie' | 'series') => (x: Movie | Series) =>
      !(hideAdult && ADULT.test(x.group)) && !out.has(this.groupId(kind, x)) && this.kidsOk(viewer, x, levels)
    const movies = find('movies', (id) => this.movie(id), may('movie'))
    const series = find('series', (id) => this.series(id), may('series'))
    const channels = this.withGuide(find('channels', (id) => this.channelsByIds([id])[0], (c) =>
      !(hideAdult && ADULT.test(c.group)) && !out.has(this.groupId('live', c))))
    return {
      channels: this.parental.markChannels(this.offerArchive(channels)),
      movies: this.parental.markVod('movie', this.asTitles(viewer, 'movie', movies)),
      series: this.parental.markVod('series', this.asTitles(viewer, 'series', series)),
    }
  }

  /**
   * The channels by guide (enabled sources, hidden channels left out): epgKey → the
   * channels using it, and of those without a guide the ones that may show a game. Not those with a
   * day and time in their name: without a guide made from it (importEvents), it isn't about these days.
   */
  private sortByGuide () {
    const ids = new Set(this.catalog.enabledIds())
    const hidden = this.hiddenSet()
    const all: Channel[] = []
    for (const r of this.db.stmt(
      `SELECT ${CHANNEL_COLS} FROM channels`
    ).iterate() as Iterable<Record<string, unknown>>) {
      if (ids.has(r.source_id as string) && !hidden.has(r.id as string)) all.push(toChannel(r))
    }
    const shown = this.shownGroups('live', all)
    const byKey = new Map<string, Channel[]>()
    const sporty: Channel[] = []
    for (const c of this.giveGuide(shown)) {
      if (!c.epgKey) {
        if (sportyChannel(asGiven(c)) && !isDated(givenName(c))) sporty.push(c)
        continue
      }
      const l = byKey.get(c.epgKey); if (l) l.push(c); else byKey.set(c.epgKey, [c])
    }
    return { byKey, sporty }
  }

  private byGuide: (ByGuide & { v: string, mild?: ByGuide }) | null = null
  /** (one for everybody, and one without what is for adults, for the profiles that don't get that) */
  private byGuideCached (viewer: Viewer): ByGuide {
    const v = this.app.v('channels', 'epg', 'pins', 'chanPrefs', 'groups') + this.catalog.enabledIds().join()
    if (this.byGuide?.v !== v) this.byGuide = { v, ...this.sortByGuide() }
    const all = this.byGuide
    if (!viewer.prefs.hideAdult && !viewer.kids) return all
    if (!all.mild) {
      const mild = (list: Channel[]) => list.filter((c) => !ADULT.test(c.group))
      const byKey = new Map([...all.byKey].map(([key, list]) => [key, mild(list)] as const).filter(([, l]) => l.length))
      all.mild = { byKey, sporty: mild(all.sporty) }
    }
    return all.mild
  }

  /** epgKey → channels using that guide */
  channelsByEpgKeyCached (viewer: Viewer) { return this.byGuideCached(viewer).byKey }

  /** Channels without a guide that may show a game, going by their name (data/sports.ts) */
  sportyWithoutGuide (viewer: Viewer): Channel[] { return this.byGuideCached(viewer).sporty }

  /** What is to come under each of these titles, the soonest first: looked for in a thread of its own */
  programmesCalled (asked: Called[]): Promise<Programme[][]> {
    const after = Date.now()
    if (this.smallGuide()) return (async () => programmesCalled(this.db, asked, after))()
    return this.catalog.aside({ job: 'called', asked, after }, new AbortController().signal)
  }

  /** Is the guide so small that a search in it takes less than handing it to another thread? */
  private smallGuide () {
    const { n } = this.db.get<{ n: number | null }>(
      'SELECT (SELECT MAX(id) FROM programmes) - (SELECT MIN(id) FROM programmes) AS n'
    )!
    return (n ?? 0) < SMALL
  }

  /** What each asker is searching for just now: one thing at a time, the newest */
  private searches = new Map<string, { give: AbortController, over: Promise<unknown> }>()

  /**
   * The same for somebody who searches: in a thread of its own (data/guideWords.ts). Whoever types on (`who`) wants
   * only the last one: the one before is given up, and waited for, as the database can't be stopped in the middle.
   */
  private async programmesFound (said: string, after: number, limit: number, who: string, signal?: AbortSignal) {
    const last = this.searches.get(who)
    last?.give.abort()
    const give = new AbortController()
    const end = () => give.abort()
    if (signal?.aborted) end()
    signal?.addEventListener('abort', end, { once: true })
    const found = (async () => {
      try {
        await last?.over
        give.signal.throwIfAborted()
        if (this.smallGuide()) return programmesWith(this.db, said, after, limit)
        return await this.catalog.aside<Programme[]>({ job: 'search', said, after, limit }, give.signal)
      } catch (e) {
        throw give.signal.aborted ? new HttpError(409, 'Another search took the place of this one.', 'overtaken') : e
      }
    })()
    const mine = { give, over: found.then(() => undefined, () => undefined) }
    this.searches.set(who, mine)
    try { return await found } finally {
      signal?.removeEventListener('abort', end)
      if (this.searches.get(who) === mine) this.searches.delete(who)
    }
  }

  /** `who`: whose search it is, for the next one of theirs to take its place */
  async searchProgrammes (viewer: Viewer, q: string, limit = 50, who = viewer.id, signal?: AbortSignal) {
    const words = q.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 0)
    if (!words.length || q.trim().length < 3) return []
    const now = Date.now()
    // Every word narrows the search in the database. (Only the first used to, and the list was cut
    // at 3000 before the others were looked at: "the simpsons" found the next 3000 programmes with
    // "the" in them and then, often, nothing.) Words with accents are left to the check below:
    // the database only ignores case for plain letters.
    const rows = await this.programmesFound(words.slice(0, 6).join(' '), now, 3000, who, signal)
    // (what the channel list leaves out isn't found here either: as it is now, and not when the search began)
    const all = this.channelsByEpgKeyCached(viewer)
    const channelsOf = (key: string) => all.get(key) ?? []
    const inTitle: Programme[] = []
    const inDesc: Programme[] = []
    for (const p of rows) {
      if (!channelsOf(p.epgKey).length) continue
      const t = (p.title + ' ' + (p.sub ?? '')).toLowerCase()
      if (words.every((w) => t.includes(w))) inTitle.push(p)
      else if (p.desc && words.every((w) => p.desc!.toLowerCase().includes(w))) inDesc.push(p)
    }
    const hits = [...inTitle, ...inDesc.slice(0, Math.max(0, limit - inTitle.length))].sort((a, b) => a.start - b.start)
    const out: { p: Programme, channels: Channel[] }[] = []
    const dedupe = new Map<string, { p: Programme, channels: Channel[] }>()
    for (const p of hits) {
      const k = p.start + '|' + p.title.toLowerCase()
      const chans = channelsOf(p.epgKey)
      const prev = dedupe.get(k)
      if (prev) {
        for (const c of chans) if (!prev.channels.some((x) => x.id === c.id)) prev.channels.push(c)
        continue
      }
      const hit = { p, channels: [...chans] }
      dedupe.set(k, hit)
      out.push(hit)
      if (out.length >= limit) break
    }
    return out
  }

  // ---------------------------------------------------------------- guide data

  /** Programmes for these guide channels between from and to (the guide loads what's on screen). */
  programmes (keys: string[], from: number, to: number): Record<string, Programme[]> {
    const out: Record<string, Programme[]> = {}
    const st = this.db.stmt(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start < ? AND start >= ? ORDER BY start`
    )
    for (const k of keys) {
      // Programmes can start up to a day before `from` and still be on
      const rows = (st.all(k, to, from - 24 * HOUR) as Record<string, unknown>[]).map(toProgramme).filter((p) =>
        p.stop > from)
      out[k] = normalize(rows)
    }
    return out
  }

  /** What each of these guide channels says is on now (null: nothing) */
  onNow (keys: string[]) {
    const out: Record<string, Pick<Programme, 'title' | 'sub' | 'start' | 'stop'> | null> = {}
    for (const key of keys) {
      const p = this.current(key)
      out[key] = p ? { title: p.title, sub: p.sub, start: p.start, stop: p.stop } : null
    }
    return out
  }

  /** The same of every guide channel there is, as words to search: its title, and what the episode or game is called */
  async allOnNow () {
    const out: Record<string, string> = {}
    const now = Date.now()
    const st = this.db.stmt(
      'SELECT title, sub FROM programmes WHERE epg_key = ? AND start <= ? AND stop > ? ORDER BY start DESC LIMIT 1'
    )
    for (const [i, { key }] of this.allGuideChannels().entries()) {
      if (i % 500 === 499) await new Promise((r) => setImmediate(r)) // (thousands: let live streams breathe)
      const p = st.get(key, now, now) as { title: string, sub: string | null } | undefined
      if (p) out[key] = p.sub ? `${p.title} · ${p.sub}` : p.title
    }
    return out
  }

  /** A guide channel's programmes that begin in this time */
  between (epgKey: string, from: number, to: number): Programme[] {
    return this.db.all(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start >= ? AND start <= ? ORDER BY start`,
      epgKey, from, to
    ).map(toProgramme)
  }

  current (epgKey: string, at = Date.now()): Programme | undefined {
    const r = this.db.get(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start <= ? AND stop > ? ORDER BY start DESC LIMIT 1`,
      epgKey, at, at
    )
    return r ? toProgramme(r) : undefined
  }

}

/** Sort, drop duplicates, clip overlaps. */
function normalize (list: Programme[]): Programme[] {
  const out: Programme[] = []
  for (const p of list) {
    const prev = out[out.length - 1]
    if (prev) {
      if (p.start === prev.start) continue
      if (prev.stop > p.start) out[out.length - 1] = { ...prev, stop: p.start }
    }
    if (p.stop > p.start) out.push(p)
  }
  return out
}

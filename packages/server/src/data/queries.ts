// The lists the UI shows: groups, channels, movies and series, by one set of rules (what is hidden, locked, for
// adults, or not for kids). What such a list is made with is in files of its own: guides.ts (a channel's guide),
// versions.ts, copies.ts, groupCounts.ts, discover.ts, nameSearch.ts, programmes.ts and managed.ts.

import { isOwnSource, collator } from '@broadcastr/core/lib/util'
import type { Channel, Group, ItemKind, Movie, Series, Episode, Source } from '@broadcastr/core/types'
import { ALL_OF, MY_GROUP, isPicks, type GroupEntry } from '@broadcastr/core/prefs'
import { usualAt } from '@broadcastr/core/lib/usual'
import { isDated } from '@broadcastr/core/lib/eventName'
import { sportyChannel } from '@broadcastr/core/sports/match'
import { givenName, mergeVariants } from '@broadcastr/core/lib/variants'
import { tagOf } from '@broadcastr/core/lib/tidyName'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { setPreferredLang } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Catalog } from './catalog'
import { Copies } from './copies'
import { Discover } from './discover'
import { GroupCounts } from './groupCounts'
import { Guides } from './guides'
import type { Joins } from './joins'
import { groupIdOf, type Lineup } from './lineup'
import { ListCache } from './listCache'
import { asGiven } from './looks'
import { Managed } from './managed'
import { NameSearch } from './nameSearch'
import type { Parental } from './parental'
import { Programmes } from './programmes'
import { atOnce, paced, rowsOf, sortedByName } from './steps'
import { Versions } from './versions'
import type { Viewer } from './viewer'
import {
  CHANNEL_COLS, MOVIE_COLS, SERIES_COLS, EPISODE_COLS, channelsByIds, toChannel, toMovie, toSeries, toEpisode, toGroup,
} from '../db/rows'

/** An IPTV provider, as opposed to your own library or a media server */
const isProvider = (s: Source) => s.type === 'xtream' || s.type === 'm3u'

/** How far back what was watched says what is usually on (ms) */
const USUAL_FROM = 60 * 86400_000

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

export class Queries {
  private lists = new ListCache(400_000, listedIn)
  /** Which guide each channel has */
  readonly guides: Guides
  /** What the guides say */
  readonly programmes: Programmes
  /** The versions of a channel, and which of them have an archive */
  readonly versions: Versions
  /** The copies of a movie or a show */
  readonly copies: Copies
  /** Every channel, for whoever sets up the lineup */
  readonly managed: Managed
  /** The numbers beside the groups */
  readonly counts: GroupCounts
  /** Movies and Series as rows to browse */
  readonly discover: Discover
  /** Channels and titles by name */
  readonly names: NameSearch

  /** Set by the server: locks and kids-profile ratings */
  parental!: Parental

  constructor (private app: App, readonly catalog: Catalog, private joins: Joins, private lineup: Lineup) {
    this.guides = new Guides(app, catalog)
    this.programmes = new Programmes(app, catalog, this.guides, (viewer) => this.channelsByEpgKeyCached(viewer))
    this.versions = new Versions(app, catalog, joins, lineup, this.guides)
    this.copies = new Copies(app, catalog, (kind, id) => (kind === 'movie' ? this.movie(id) : this.series(id)))
    this.managed = new Managed(app, catalog, joins, lineup, this.guides, this.versions, this.lists)
    this.counts = new GroupCounts(app, this, joins, lineup, this.guides, this.copies)
    this.discover = new Discover(app, this)
    this.names = new NameSearch(app, this, lineup)
  }

  private get db () { return this.app.db }

  // ---------------------------------------------------------------- per-user bits

  chanPrefs () { return this.lineup.channels() }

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
    const names = this.catalog.names()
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
    const counts = counted ? this.counts.of(viewer, kind) : undefined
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

  /** The source an "All from this provider" key names, if it is one of those (and the source is on) */
  private allOf (groupKey: string): string | undefined {
    if (!groupKey.startsWith(ALL_OF)) return undefined
    const id = groupKey.slice(ALL_OF.length)
    return this.catalog.enabledIds().includes(id) ? id : undefined
  }

  /** Group ids are `${sourceId}:${kind}:${name}`, and source ids may contain ':' (libraries), so look them up */
  group (key: string) {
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
    return r ? this.versions.offerArchive(this.guides.withGuide([toChannel(r)]))[0] : undefined
  }

  channelsFor (viewer: Viewer, groupKey: string, sort: 'provider' | 'name' = 'provider'): Promise<Channel[]> {
    const key = this.channelsKey(viewer, groupKey, sort)
    if (!key) return Promise.resolve(this.parental.markChannels(this.buildChannels(viewer, groupKey, sort)))
    return this.lists.get(key, async () => {
      await this.guides.guidesFirst()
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
      const id = groupIdOf('live', c)
      return [groups.get(id) ?? 1e9, within.get(id)?.get(c.id) ?? 1e9, place.get(c)!]
    }
    const places = new Map(list.map((c) => [c, at(c)]))
    return [...list].sort((a, b) => {
      const [x, y] = [places.get(a)!, places.get(b)!]
      // (only among the channels of one group does their own order count)
      return x[0] - y[0] || (groupIdOf('live', a) === groupIdOf('live', b) ? x[1] - y[1] : 0) || x[2] - y[2]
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
      list = channelsByIds(this.db, favs).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'recent') {
      list = channelsByIds(this.db, this.recentChannelIds(viewer.id)).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'usual') {
      // What is usually on at about this time (core/src/lib/usual.ts): Home's first row of channels
      const plays = this.db.all<{ id: string, started: number, seconds: number }>(
        "SELECT group_id id, started, seconds FROM plays WHERE user_id = ? AND kind IN ('live', 'catchup') AND started > ?",
        viewer.id, Date.now() - USUAL_FROM
      )
      list = channelsByIds(this.db, usualAt(plays, Date.now())).filter((c) => ids.has(c.sourceId))
    } else if (groupKey.startsWith(MY_GROUP)) {
      list = channelsByIds(this.db, this.myItems(groupKey)).filter((c) => ids.has(c.sourceId))
    } else if (groupKey === 'all') {
      const all: Channel[] = []
      yield * rowsOf(this.db, 'channels', CHANNEL_COLS, (r) => {
        if (ids.has(r.source_id as string)) all.push(toChannel(r))
      })
      list = all
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list = this.lineup.shown('live', list)
    } else if (this.allOf(groupKey)) {
      list = this.db.all(
        `SELECT ${CHANNEL_COLS} FROM channels WHERE source_id = ?`,
        this.allOf(groupKey)!
      ).map(toChannel)
      if (p.hideAdult || viewer.kids) list = list.filter((c) => !ADULT.test(c.group))
      list = this.lineup.shown('live', list)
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
    const hidden = this.lineup.hidden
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
      list = [...list, ...channelsByIds(this.db, this.joins.others(list)).filter((c) =>
        ids.has(c.sourceId) && (p.showHidden || !hidden.has(c.id))
          && !((p.hideAdult || viewer.kids) && ADULT.test(c.group)))]
    }
    let out = this.guides.giveGuide(list)
    yield
    if (p.combineVariants) out = mergeVariants(out, p.qualityPref, this.lineup.first, this.joins.key)
    yield
    if (p.hideNoGuide) out = out.filter((c) => c.epgKey)
    return this.versions.offerArchive(out)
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
    const map = (r: Record<string, unknown>) => this.copies.matched(rowMap(r))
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
        : isPicks(groupKey) ? this.discover.titles(kind, groupKey).flat()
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
          if (this.lineup.hiddenGroups.has(groupIdOf(kind, x))) continue
          if (this.kidsOk(viewer, x)) { list.push(x); if (list.length >= 300) break }
        }
      }
      return this.copies.asTitles(viewer, kind, list)
    } else if (groupKey === 'all') {
      const all: (Movie | Series)[] = []
      yield * rowsOf(this.db, table, cols, (r) => { if (ids.has(r.source_id as string)) all.push(map(r)) })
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
    if (spans) list = this.lineup.shown(kind, list)
    if (viewer.kids) {
      const levels = this.parental.levels()
      list = list.filter((x) => this.kidsOk(viewer, x, levels))
    }
    yield
    if (sort === 'name') list = yield * sortedByName(list)
    else if (sort === 'added') list.sort((a, b) => (b.added ?? 0) - (a.added ?? 0))
    yield
    this.copies.tmdbIndex(kind)
    yield
    return this.copies.asTitles(viewer, kind, list)
  }

  /** Kids profiles: no adult categories, and nothing rated above the profile's limit */
  kidsOk (viewer: Viewer, x: { id: string, group?: string }, levels?: Map<string, number>) {
    return !viewer.kids || this.parental.allowedForKids(x, viewer.maxRating, viewer.allowUnrated !== false, levels)
  }

  /**
   * The channels by guide (enabled sources, hidden channels left out): epgKey → the
   * channels using it, and of those without a guide the ones that may show a game. Not those with a
   * day and time in their name: without a guide made from it (importEvents), it isn't about these days.
   */
  private sortByGuide () {
    const ids = new Set(this.catalog.enabledIds())
    const hidden = this.lineup.hidden
    const all: Channel[] = []
    for (const r of this.db.stmt(
      `SELECT ${CHANNEL_COLS} FROM channels`
    ).iterate() as Iterable<Record<string, unknown>>) {
      if (ids.has(r.source_id as string) && !hidden.has(r.id as string)) all.push(toChannel(r))
    }
    const shown = this.lineup.shown('live', all)
    const byKey = new Map<string, Channel[]>()
    const sporty: Channel[] = []
    for (const c of this.guides.giveGuide(shown)) {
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
}

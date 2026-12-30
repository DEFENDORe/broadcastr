// Importing from an Xtream Codes provider: its channels, movies and shows (in the import worker, see worker.ts),
// what it offers, and one show's episodes.
//
// Ids are stable (stream id or URL hash), so refreshing keeps favourites and resume positions.
// Items that disappeared from the source are removed at the end.

import {
  UNCATEGORIZED, type Source, type SourceLogin, type ProviderOffers, type Channel, type Movie, type Series,
  type Episode, type ItemKind,
} from '@broadcastr/core/types'
import { isSeparator } from '@broadcastr/core/lib/contentFilter'
import { accountOf, archiveDaysOf, formatsOf, liveOffers } from '@broadcastr/core/import/offers'
import { XtreamClient, accepted, toArray, type XtreamCategory, type XtreamAuth } from '@broadcastr/core/import/xtream'
import type { Db } from '../db/sqlite'
import { channelParams, movieParams, seriesParams, episodeParams } from '../db/rows'
import { getJson } from '../net/fetch'
import { fromXtreamInfo, merge, type Art } from '@broadcastr/core/lib/artInfo'
import { BATCH, upserts, GroupCollector, GroupFilter, activeFilter, hasAny, prune, type Reporter } from './shared'
import { importEvents } from './xmltv'
import { letOthers } from '../db/turns'

/** How often it is told that there is more, while a list is read for the first time (ms) */
const TELL_EVERY = 5000

const catMap = (cats: XtreamCategory[]) => {
  const m = new Map<string, { name: string, order: number }>()
  toArray<XtreamCategory>(cats).forEach((c, i) =>
    c && m.set(String(c.category_id), { name: text(c.category_name)?.trim() || UNCATEGORIZED, order: i }))
  return m
}
/** A provider's group for an entry. Some only send the list of all it is in */
const categoryOf = (x: { category_id?: unknown, category_ids?: unknown }) =>
  text(x.category_id) ?? text(toArray(x.category_ids)[0]) ?? ''
/** ".mkv" from some, "mkv" from others */
const extOf = (v: unknown) => text(v)?.replace(/^\./, '').toLowerCase() || 'mp4'
const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : undefined }
/** Whatever a provider puts where a text belongs (a year as a number, a list, an object), as a text or as nothing */
const text = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' && v ? v : undefined)
/** The year in what a provider says ("2019-05-01", "01/05/2019", "May 2019"), else the one its name ends with */
const yearOf = (name: unknown, ...said: unknown[]) => {
  for (const s of said) {
    const y = /(?<!\d)(?:19|20)\d{2}(?!\d)/.exec(text(s) ?? '')?.[0]
    if (y) return y
  }
  return /\(((?:19|20)\d{2})\)\s*$/.exec(text(name) ?? '')?.[1]
}
/**
 * A list's entries, without what is none: nothing at all, or something with no number of its own. One such entry
 * must not cost the whole list; and an error sent in place of a list has none that count, so it reads as empty.
 */
const rowsOf = (list: unknown, id: 'stream_id' | 'series_id' | 'id') =>
  toArray<any>(list).filter((x) => x && typeof x === 'object' && text(x[id]) && num(x[id]) !== undefined)

export const xtreamFor = (source: Source) => new XtreamClient(source, (url) => getJson(url, { timeout: 120_000 }))

/** How many streams the provider counts on one of its logins just now, and allows. Undefined: it can't be told */
export async function countedOn (source: Source | undefined, login: number) {
  if (source?.type !== 'xtream') return undefined
  const who = login ? source.logins?.[login - 1] : source
  if (!who) return undefined
  const { server } = source
  const { username, password } = who
  const client = new XtreamClient({ server, username, password }, (url) => getJson(url, { timeout: 5000 }))
  const { activeConnections: active, maxConnections: most } = accountOf(await client.account())
  return active === undefined || !most ? undefined : { active, most }
}

/** Does the provider say that one of its logins has a stream free just now? Undefined: it can't be told */
export async function hasRoom (source: Source | undefined, login: number): Promise<boolean | undefined> {
  const n = await countedOn(source, login)
  return n && n.active < n.most
}

/**
 * Asks the provider about each of a source's extra logins: how many streams it allows, when it
 * runs out, and whether it is accepted at all (one that isn't is left unused until it is). A login
 * the provider could not be asked about keeps what was known.
 */
export async function checkLogins (source: Source): Promise<SourceLogin[]> {
  return Promise.all((source.logins ?? []).map(async (login): Promise<SourceLogin> => {
    const { account: _was, problem: _old, ...kept } = login
    let a: XtreamAuth
    try {
      a = await new XtreamClient(
        { server: source.server, username: login.username, password: login.password },
        (url) => getJson(url, { timeout: 30_000 })
      ).account()
    } catch { return login }
    const ui = a?.user_info
    if (!ui || !accepted(ui)) {
      return { ...kept, problem: 'The provider did not accept this username and password.' }
    }
    const account = {
      status: ui.status,
      expires: num(ui.exp_date) ? num(ui.exp_date)! * 1000 : undefined,
      maxConnections: num(ui.max_connections),
    }
    const dead = /expired|banned|disabled/i.test(ui.status ?? '')
    return {
      ...kept,
      account,
      ...(dead ? { problem: `The provider says this login is ${ui.status!.toLowerCase()}.` } : {}),
    }
  }))
}

/**
 * What a provider offers, without loading anything: for the setup, and for "Test" in Settings.
 * The channel list is read whole, the only place that says which channels have catch-up; of the
 * films and series only the groups. What it doesn't answer is left out.
 */
export async function lookAtProvider (source: Source): Promise<Pick<Source, 'account' | 'offers'>> {
  const x = xtreamFor(source)
  const auth = await x.auth()
  const groups = (list: Promise<XtreamCategory[]>) =>
    list.then(
      (l) => ({ groups: toArray<XtreamCategory>(l).filter((c) => c?.category_id !== undefined).length }),
      () => undefined
    )
  const [live, movies, series] = await Promise.all([
    x.liveStreams().then(liveOffers, () => undefined),
    groups(x.vodCategories()),
    groups(x.seriesCategories()),
  ])
  return { account: accountOf(auth), offers: { live, movies, series, formats: formatsOf(auth) } }
}

export async function importXtream (db: Db, source: Source, report: Reporter) {
  const sid = source.id
  const x = xtreamFor(source)
  const st = upserts(db)
  // (each time it is said, every page that is open has its lists made again. One that is read again has them all
  // already: there it is said once a list is through)
  let told = 0
  const tell = (tables: string[], last: boolean) => {
    if (!last && (source.lastSync || Date.now() - told < TELL_EVERY)) return
    told = Date.now()
    report.changed(tables)
  }
  report.progress({ phase: 'Signing in' })
  const auth = await x.auth()
  const offers: ProviderOffers = { formats: formatsOf(auth) }
  // The limit follows what the provider reports (see streamLimits) unless one was set by hand.
  // Older versions copied the reported number into the hand-set field: a number that still
  // equals the last report is such a copy, and is let go so a bigger subscription is noticed.
  const copied = source.maxConnections !== undefined && source.maxConnections === source.account?.maxConnections
  report.patchSource({
    timezone: auth.server_info?.timezone || undefined,
    ...(copied ? { maxConnections: undefined } : {}),
    account: accountOf(auth),
    ...(source.logins?.length ? { logins: await checkLogins(source) } : {}),
  })

  const groups = new GroupCollector(sid)
  const counts = { live: 0, movie: 0, series: 0 }
  const filter = new GroupFilter(activeFilter(source))
  // A list that doesn't come (the provider is busy) leaves what was there before, and is asked for again soon
  const failed: ItemKind[] = []
  const missed: string[] = []
  const keepAsItWas = async (kind: ItemKind, cats: Promise<XtreamCategory[]>, e: unknown) => {
    const table = kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series'
    console.warn(`[import] ${table} failed`, e)
    failed.push(kind)
    groups.keep(db, kind)
    const ids = new Set(db.all<{ id: string }>(`SELECT id FROM ${table} WHERE source_id = ?`, sid).map((r) => r.id))
    // (some providers have no films at all, and an error is how they say so: nothing to tell anybody)
    if (ids.size || catMap(await cats.catch(() => [])).size) missed.push(table)
    return ids
  }

  // ---- Live first: it's what people open the app for
  report.progress({ phase: 'Loading live channels' })
  const [liveCats, live] = await Promise.all([x.liveCategories(), x.liveStreams()])
  const lc = catMap(liveCats)
  const nothing = () => new Error('The list came, with nothing in it')
  lc.forEach((c) => { if (filter.group(c.name, 'live')) groups.ensure('live', c.name, c.order) })
  let liveSeen = new Set<string>()
  const liveArr = rowsOf(live, 'stream_id')
  if (!liveArr.length && hasAny(db, 'channels', sid)) {
    liveSeen = await keepAsItWas('live', Promise.resolve(toArray<XtreamCategory>(liveCats)), nothing())
  } else offers.live = liveOffers(liveArr)
  for (let i = 0; i < liveArr.length; i += BATCH) {
    const rows: Channel[] = []
    for (const s of liveArr.slice(i, i + BATCH)) {
      const id = `${sid}:l:${s.stream_id}`
      if (liveSeen.has(id)) continue
      const group = lc.get(categoryOf(s))?.name || UNCATEGORIZED
      filter.count(group, 'live')
      if (!filter.group(group, 'live') || !filter.title(String(s.name ?? ''))) { filter.skipped++; continue }
      if (isSeparator(String(s.name ?? ''))) continue
      liveSeen.add(id)
      groups.add('live', group)
      rows.push({
        id, sourceId: sid, name: String(s.name ?? '').trim() || 'Channel ' + s.stream_id, group,
        logo: text(s.stream_icon), tvgId: text(s.epg_channel_id)?.toLowerCase(),
        streamId: Number(s.stream_id), num: num(s.num), archiveDays: archiveDaysOf(s),
      })
    }
    db.tx(() => { for (const r of rows) st.channel.run(...channelParams(r)) })
    groups.flush(db)
    tell(['channels', 'groups'], i + BATCH >= liveArr.length)
    report.progress({
      phase: 'Loading live channels',
      percent: Math.min(100, ((i + BATCH) / liveArr.length) * 100),
      detail: `${Math.min(i + BATCH, liveArr.length).toLocaleString()} channels`,
    })
    await letOthers()
  }
  counts.live = liveSeen.size
  await prune(db, 'channels', sid, liveSeen)

  // ---- Movies
  report.progress({ phase: 'Loading movies' })
  let movieSeen = new Set<string>()
  const vodGroups = x.vodCategories()
  try {
    const [vodCats, vod] = await Promise.all([vodGroups, x.vodStreams()])
    const vc = catMap(vodCats)
    vc.forEach((c) => { if (filter.group(c.name, 'movie')) groups.ensure('movie', c.name, c.order) })
    const arr = rowsOf(vod, 'stream_id')
    if (!arr.length && hasAny(db, 'movies', sid)) throw nothing()
    offers.movies = { total: arr.length, groups: vc.size }
    for (let i = 0; i < arr.length; i += BATCH) {
      const rows: Movie[] = []
      for (const v of arr.slice(i, i + BATCH)) {
        const id = `${sid}:m:${v.stream_id}`
        if (movieSeen.has(id)) continue
        const group = vc.get(categoryOf(v))?.name || UNCATEGORIZED
        filter.count(group, 'movie')
        if (!filter.group(group, 'movie') || !filter.title(String(v.name ?? ''))) { filter.skipped++; continue }
        movieSeen.add(id)
        groups.add('movie', group)
        const rating = num(v.rating_5based) ? num(v.rating_5based)! * 2 : num(v.rating)
        rows.push({
          id,
          sourceId: sid,
          name: String(v.name ?? '').trim() || 'Movie ' + v.stream_id,
          group,
          poster: text(v.stream_icon),
          rating: rating || undefined,
          year: yearOf(v.name, v.year),
          added: num(v.added) ? num(v.added)! * 1000 : undefined,
          streamId: Number(v.stream_id),
          ext: extOf(v.container_extension),
        })
      }
      db.tx(() => { for (const r of rows) st.movie.run(...movieParams(r)) })
      groups.flush(db)
      tell(['movies', 'groups'], i + BATCH >= arr.length)
      report.progress({
        phase: 'Loading movies',
        percent: Math.min(100, ((i + BATCH) / arr.length) * 100),
        detail: `${Math.min(i + BATCH, arr.length).toLocaleString()} movies`,
      })
      await letOthers()
    }
  } catch (e) {
    movieSeen = await keepAsItWas('movie', vodGroups, e)
  }
  counts.movie = movieSeen.size
  await prune(db, 'movies', sid, movieSeen)

  // ---- Series (episodes load when a show is opened)
  report.progress({ phase: 'Loading series' })
  let seriesSeen = new Set<string>()
  const seriesGroups = x.seriesCategories()
  try {
    const [sCats, ser] = await Promise.all([seriesGroups, x.series()])
    const sc = catMap(sCats)
    sc.forEach((c) => { if (filter.group(c.name, 'series')) groups.ensure('series', c.name, c.order) })
    const arr = rowsOf(ser, 'series_id')
    if (!arr.length && hasAny(db, 'series', sid)) throw nothing()
    offers.series = { total: arr.length, groups: sc.size }
    for (let i = 0; i < arr.length; i += BATCH) {
      const rows: Series[] = []
      for (const s of arr.slice(i, i + BATCH)) {
        const id = `${sid}:s:${s.series_id}`
        if (seriesSeen.has(id)) continue
        const group = sc.get(categoryOf(s))?.name || UNCATEGORIZED
        filter.count(group, 'series')
        if (!filter.group(group, 'series') || !filter.title(String(s.name ?? ''))) { filter.skipped++; continue }
        seriesSeen.add(id)
        groups.add('series', group)
        rows.push({
          id,
          sourceId: sid,
          name: String(s.name ?? '').trim() || 'Series ' + s.series_id,
          group,
          poster: text(s.cover),
          plot: text(s.plot),
          rating: num(s.rating) || undefined,
          year: yearOf(s.name, s.releaseDate, s.release_date, s.year),
          seriesId: Number(s.series_id),
          added: num(s.last_modified) ? num(s.last_modified)! * 1000 : undefined,
        })
      }
      db.tx(() => { for (const r of rows) st.series.run(...seriesParams(r)) })
      groups.flush(db)
      tell(['series', 'groups'], i + BATCH >= arr.length)
      report.progress({
        phase: 'Loading series',
        percent: Math.min(100, ((i + BATCH) / arr.length) * 100),
        detail: `${Math.min(i + BATCH, arr.length).toLocaleString()} shows`,
      })
      await letOthers()
    }
  } catch (e) {
    seriesSeen = await keepAsItWas('series', seriesGroups, e)
  }
  counts.series = seriesSeen.size
  await prune(db, 'series', sid, seriesSeen)

  groups.flush(db, true)
  importEvents(db)
  report.changed(['channels', 'movies', 'series', 'groups', 'programmes', 'epg'])
  report.patchSource({
    lastSync: Date.now(),
    counts: { ...source.counts, ...counts },
    status: missed.length
      ? `Your provider didn't send its ${missed.join(' and ')} this time. Those from before are kept, and it is asked again soon.`
      : undefined,
    incomplete: failed.length > 0 || undefined,
    catalog: [
      ...filter.catalog(),
      ...(source.catalog ?? []).filter((c) => failed.some((kind) => kind === c.kind)),
    ],
    skipped: filter.skipped,
    offers: {
      ...offers,
      live: offers.live ?? source.offers?.live,
      movies: offers.movies ?? source.offers?.movies,
      series: offers.series ?? source.offers?.series,
    },
  })
  return { counts, epgUrl: source.epgUrl || x.xmltvUrl }
}

/**
 * Seasons sent as a list, with no number of their own: what an episode says of its season tells whether the first of
 * them is the specials. (PHP sends a list, and not an object, just when its seasons count from 0.) Where all say 0,
 * which says nothing, they count from 1.
 */
function seasonsInOrder (lists: any[][]) {
  const at = lists.findIndex((l) => rowsOf(l, 'id').some((e) => num(e.season)))
  const said = at < 0 ? undefined : num(rowsOf(lists[at], 'id').find((e) => num(e.season))!.season)
  const first = said === at ? 0 : 1
  return lists.map((l, i) => [String(i + first), l] as const)
}

/** A show's episodes, asked for when somebody opens it or it may have a new one */
/**
 * Asks the provider for a show's episodes. True: they are others than there were. Only then is anybody told: the
 * show's page listens for that, and it is what asked.
 */
export async function loadXtreamEpisodes (db: Db, source: Source, series: Series): Promise<boolean> {
  const stored = () => JSON.stringify(db.all('SELECT * FROM episodes WHERE series_key = ? ORDER BY id', series.id))
  const x = xtreamFor(source)
  const info = await x.seriesInfo(series.seriesId!)
  const eps: Episode[] = []
  const bySeason = info.episodes && !Array.isArray(info.episodes)
    ? Object.entries(info.episodes)
    : seasonsInOrder(toArray<any[]>(info.episodes))
  for (const [seasonKey, list] of bySeason) {
    for (const e of rowsOf(list, 'id')) {
      eps.push({
        id: `${series.id}:${e.id}`,
        seriesKey: series.id,
        // (0 is for specials, and some say it of everything: then it goes by the season it is listed under)
        season: num(e.season) || (num(seasonKey) ?? num(e.season) ?? 1),
        episode: Number(e.episode_num) || 0,
        title: text(e.title) || `Episode ${e.episode_num}`,
        streamId: Number(e.id),
        ext: extOf(e.container_extension),
        plot: text(e.info?.plot),
        duration: num(e.info?.duration_secs) || undefined,
        image: text(e.info?.movie_image),
      })
    }
  }
  // (a provider in trouble answers properly, with nothing in it: as with its lists, what there was stays)
  if (!eps.length && db.get('SELECT 1 FROM episodes WHERE series_key = ? LIMIT 1', series.id)) {
    throw new Error('Your provider sent no episodes this time. Those from before are kept.')
  }
  const before = stored()
  const st = upserts(db).episode
  db.tx(() => {
    db.run('DELETE FROM episodes WHERE series_key = ?', series.id)
    for (const e of eps) st.run(...episodeParams(e))
  })
  if (info.info) {
    const cur = db.docs<Art>('art').get(series.id) ?? { id: series.id }
    db.run(
      'INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)',
      series.id,
      JSON.stringify({ ...merge(cur, fromXtreamInfo(info.info)), provider: Date.now() })
    )
    if (!series.plot || !series.poster) {
      db.run(
        'UPDATE series SET plot = COALESCE(plot, ?), poster = COALESCE(poster, ?) WHERE id = ?',
        text(info.info.plot) ?? null, text(info.info.cover) ?? null, series.id
      )
    }
  }
  return stored() !== before
}

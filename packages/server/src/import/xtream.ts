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
import { XtreamClient, toArray, type XtreamCategory, type XtreamAuth } from '@broadcastr/core/import/xtream'
import type { Db } from '../db/sqlite'
import { channelParams, movieParams, seriesParams, episodeParams } from '../db/rows'
import { getJson } from '../net/fetch'
import { fromXtreamInfo, merge, type Art } from '@broadcastr/core/lib/artInfo'
import { BATCH, upserts, GroupCollector, GroupFilter, activeFilter, hasAny, prune, type Reporter } from './shared'
import { importEvents } from './xmltv'

const catMap = (cats: XtreamCategory[]) => {
  const m = new Map<string, { name: string, order: number }>()
  toArray<XtreamCategory>(cats).forEach((c, i) =>
    c && m.set(String(c.category_id), { name: text(c.category_name)?.trim() || UNCATEGORIZED, order: i }))
  return m
}
const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : undefined }
/** Whatever a provider puts where a text belongs (a year as a number, a list, an object), as a text or as nothing */
const text = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' && v ? v : undefined)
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
    if (!ui || String(ui.auth) !== '1') {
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
      const group = lc.get(String(s.category_id ?? ''))?.name || UNCATEGORIZED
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
    report.changed(['channels', 'groups'])
    report.progress({
      phase: 'Loading live channels',
      percent: Math.min(100, ((i + BATCH) / liveArr.length) * 100),
      detail: `${Math.min(i + BATCH, liveArr.length).toLocaleString()} channels`,
    })
    await new Promise((r) => setImmediate(r))
  }
  counts.live = liveSeen.size
  prune(db, 'channels', sid, liveSeen)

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
        const group = vc.get(String(v.category_id ?? ''))?.name || UNCATEGORIZED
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
          year: text(v.year) || /\((\d{4})\)\s*$/.exec(v.name || '')?.[1],
          added: num(v.added) ? num(v.added)! * 1000 : undefined,
          streamId: Number(v.stream_id),
          ext: text(v.container_extension) || 'mp4',
        })
      }
      db.tx(() => { for (const r of rows) st.movie.run(...movieParams(r)) })
      groups.flush(db)
      report.changed(['movies', 'groups'])
      report.progress({
        phase: 'Loading movies',
        percent: Math.min(100, ((i + BATCH) / arr.length) * 100),
        detail: `${Math.min(i + BATCH, arr.length).toLocaleString()} movies`,
      })
      await new Promise((r) => setImmediate(r))
    }
  } catch (e) {
    movieSeen = await keepAsItWas('movie', vodGroups, e)
  }
  counts.movie = movieSeen.size
  prune(db, 'movies', sid, movieSeen)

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
        const group = sc.get(String(s.category_id ?? ''))?.name || UNCATEGORIZED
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
          year: (text(s.releaseDate) || text(s.release_date) || text(s.year))?.slice(0, 4),
          seriesId: Number(s.series_id),
          added: num(s.last_modified) ? num(s.last_modified)! * 1000 : undefined,
        })
      }
      db.tx(() => { for (const r of rows) st.series.run(...seriesParams(r)) })
      groups.flush(db)
      report.changed(['series', 'groups'])
      report.progress({
        phase: 'Loading series',
        percent: Math.min(100, ((i + BATCH) / arr.length) * 100),
        detail: `${Math.min(i + BATCH, arr.length).toLocaleString()} shows`,
      })
      await new Promise((r) => setImmediate(r))
    }
  } catch (e) {
    seriesSeen = await keepAsItWas('series', seriesGroups, e)
  }
  counts.series = seriesSeen.size
  prune(db, 'series', sid, seriesSeen)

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

/** A show's episodes, asked for when somebody opens it or it may have a new one */
export async function loadXtreamEpisodes (db: Db, source: Source, series: Series): Promise<Episode[]> {
  const x = xtreamFor(source)
  const info = await x.seriesInfo(series.seriesId!)
  const eps: Episode[] = []
  const bySeason = info.episodes && !Array.isArray(info.episodes)
    ? Object.entries(info.episodes)
    : toArray<any[]>(info.episodes).map((e, i) => [String(i + 1), e] as const)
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
        ext: text(e.container_extension) || 'mp4',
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
  return eps.sort((a, b) => a.season - b.season || a.episode - b.episode)
}

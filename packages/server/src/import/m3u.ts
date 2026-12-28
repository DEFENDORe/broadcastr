// Importing an M3U playlist.

import { M3uParser } from '@broadcastr/core/import/M3uParser'
import { isSeparator } from '@broadcastr/core/lib/contentFilter'
import {
  UNCATEGORIZED, type Source, type Channel, type Movie, type Series, type Episode,
} from '@broadcastr/core/types'
import { classifyM3u } from '@broadcastr/core/import/classify'
import { episodeAlone, fileExt, parseEpisodeTitle } from '@broadcastr/core/lib/util'
import { openSource } from '../net/fetch'
import { channelParams, movieParams, seriesParams, episodeParams } from '../db/rows'
import type { Db } from '../db/sqlite'
import { ItemIds } from './itemIds'
import { ShowIds } from './showIds'
import {
  upserts, GroupCollector, GroupFilter, activeFilter, BATCH, hasAny, prune, type Reporter,
} from './shared'
import { importEvents } from './xmltv'
import { letOthers } from '../db/turns'

export async function importM3u (db: Db, source: Source, report: Reporter, filePath?: string) {
  const sid = source.id
  report.progress({ phase: 'Downloading playlist' })
  const opened = await openSource(filePath ?? source.url!)
  const st = upserts(db)
  const groups = new GroupCollector(sid)
  const filter = new GroupFilter(activeFilter(source))
  const ids = {
    channels: new ItemIds(db, 'channels', sid),
    movies: new ItemIds(db, 'movies', sid),
    episodes: new ItemIds(db, 'episodes', sid),
  }
  const shows = new ShowIds(db, sid)
  // A playlist that is read for the first time shows up as it comes. One that is read again is only written once it
  // is all here: which of its items had another address before can't be told sooner (itemIds.ts), and one that
  // breaks off leaves everything as it was
  const again = Object.values(ids).some((x) => x.any)
  const channels: (Channel & { extra?: Record<string, unknown> })[] = []
  const movies: Movie[] = []
  const seriesMap = new Map<string, Series>()
  const newSeries: Series[] = []
  const episodes: Episode[] = []
  const epCount = new Map<string, number>()
  let num = 0
  let detectedEpg: string | undefined
  let total = 0
  let written = 0
  let lastGroupFlush = 0

  const waiting = () => channels.length + movies.length + episodes.length + newSeries.length
  /** Writes the next of what was read, in the order of the playlist: its lists are in that order too */
  const flush = () => {
    const c = channels.splice(0, BATCH), m = movies.splice(0, BATCH)
    const e = episodes.splice(0, BATCH), ns = newSeries.splice(0, BATCH)
    const tables: string[] = []
    db.tx(() => {
      for (const x of c) st.channel.run(...channelParams(x))
      for (const x of m) st.movie.run(...movieParams(x))
      for (const x of ns) st.series.run(...seriesParams(x))
      for (const x of e) st.episode.run(...episodeParams(x))
    })
    if (c.length) tables.push('channels')
    if (m.length) tables.push('movies')
    if (ns.length) tables.push('series')
    if (e.length) tables.push('episodes')
    written += c.length + m.length + e.length
    // (of a list that is read again there is nothing to see yet: all of it is told at the end)
    if (again) return
    if (Date.now() - lastGroupFlush > 2000) {
      lastGroupFlush = Date.now()
      groups.flush(db)
      tables.push('groups')
    }
    if (tables.length) report.changed(tables)
  }

  await new Promise<void>((resolve, reject) => {
    const parser = new M3uParser(opened.stream, opened.size)
    parser.throttle = async () => {
      while (!again && waiting() >= BATCH) {
        flush()
        // Let the event loop breathe between batches (progress messages, cancellation), and others write
        await letOthers()
      }
    }
    // The guide a playlist names is fetched like any other address: web addresses only (a file
    // path here would have the server read its own files, or a device that never ends)
    parser.on('header', (h) => { if (/^https?:\/\//i.test(h.epgUrl ?? '')) detectedEpg = h.epgUrl })
    parser.on('items', (items) => {
      total += items.length
      for (const it of items) {
        const rawGroup = it.groupTitle.trim()
        const title = it.title || it.tvgName || 'Untitled'
        filter.count(rawGroup)
        if (!filter.group(rawGroup) || !filter.title(title)) { filter.skipped++; continue }
        if (isSeparator(title)) continue
        const group = rawGroup || UNCATEGORIZED
        const kind = classifyM3u(it)
        if (kind === 'live') {
          const id = ids.channels.take(`${sid}:l`, it.url)
          if (!id) continue
          channels.push({
            id,
            sourceId: sid,
            name: title,
            group,
            logo: it.tvgLogo || undefined,
            tvgId: it.tvgId ? it.tvgId.toLowerCase() : undefined,
            url: it.url,
            num: it.number ?? ++num,
            catchup: it.catchup,
            archiveDays: it.catchup?.days,
            // (the name it has in guides, where that is another: "BBC One" beside "UK ★ BBC1 FHD")
            ...(it.tvgName && it.tvgName !== title ? { extra: { tvgName: it.tvgName } } : {}),
          })
          groups.add('live', group)
        } else if (kind === 'movie') {
          const id = ids.movies.take(`${sid}:m`, it.url)
          if (!id) continue
          const year = /[([{]((?:19|20)\d\d)[)\]}]\s*$/.exec(title)?.[1]
          movies.push({
            id,
            sourceId: sid,
            name: title,
            group,
            poster: it.tvgLogo || undefined,
            url: it.url,
            ext: fileExt(it.url) || undefined,
            year,
          })
          groups.add('movie', group)
        } else {
          const ep = parseEpisodeTitle(title) ?? episodeAlone(title)
          const show = ep?.show || title
          const key = shows.of(group, show)
          if (!seriesMap.has(key)) {
            const s: Series = { id: key, sourceId: sid, name: show, group, poster: it.tvgLogo || undefined }
            seriesMap.set(key, s)
            newSeries.push(s)
            groups.add('series', group)
          }
          const n = (epCount.get(key) ?? 0) + 1
          epCount.set(key, n)
          const id = ids.episodes.take(key, it.url)
          if (!id) continue
          episodes.push({
            id, seriesKey: key, season: ep?.season ?? 1, episode: ep?.episode ?? n, last: ep?.last,
            title: ep?.rest || title, url: it.url, ext: fileExt(it.url) || undefined, image: it.tvgLogo || undefined,
          })
        }
      }
    })
    parser.on('progress', (p) => {
      report.progress({
        phase: 'Reading playlist',
        percent: Number.isFinite(p.percent) ? p.percent : undefined,
        detail: `${total.toLocaleString()} read${
          again ? '' : ` · ${written.toLocaleString()} saved`}${filter.skipped ? ` · ${filter.skipped.toLocaleString()} filtered out` : ''}`,
      })
    })
    parser.on('done', () => {
      const had = !total && (['channels', 'movies', 'series'] as const).some((t) => hasAny(db, t, sid))
      if (had) { reject(new Error('The playlist came with nothing in it. What was there before is kept.')); return }
      resolve()
    })
    parser.on('error', reject)
  })

  if (again) report.progress({ phase: 'Saving playlist' })
  ids.channels.carryOver(channels)
  ids.movies.carryOver(movies)
  // (of a list read for the first time there is nothing from before, and most of it is written)
  if (again) shows.carryOver(seriesMap, episodes, ids.episodes)
  ids.episodes.carryOver(episodes)
  while (waiting()) { flush(); await letOthers() }
  groups.flush(db, true)

  report.progress({ phase: 'Cleaning up' })
  // Episodes of these shows that weren't in this import
  const del = db.raw.prepare('DELETE FROM episodes WHERE id = ?')
  for (const key of seriesMap.keys()) {
    const stale = db.all<{ id: string }>(
      'SELECT id FROM episodes WHERE series_key = ?',
      key
    ).filter((r) => !ids.episodes.seen.has(r.id))
    if (stale.length) db.tx(() => { for (const r of stale) del.run(r.id) })
  }
  await prune(db, 'channels', sid, ids.channels.seen)
  await prune(db, 'movies', sid, ids.movies.seen)
  await prune(db, 'series', sid, new Set(seriesMap.keys()))
  importEvents(db)
  report.changed(['channels', 'movies', 'series', 'groups', 'episodes', 'programmes', 'epg'])

  // The guide the list names is asked of the list each time: kept with the source as it once was, it went before every
  // later one, and after a new password the guide was asked for with the old one for good. What was kept so is taken
  // out: it is the one the list names, but for the host and the login. Another one is somebody's own choice, and stays.
  const own = source.epgUrl && detectedEpg && pathOf(source.epgUrl) === pathOf(detectedEpg) ? undefined : source.epgUrl
  const epgUrl = own || detectedEpg
  const counts = { live: groups.count('live'), movie: groups.count('movie'), series: groups.count('series') }
  report.patchSource({
    lastSync: Date.now(),
    counts: { ...source.counts, ...counts },
    status: undefined,
    epgUrl: own,
    catalog: filter.catalog(),
    skipped: filter.skipped,
  })
  return { counts, epgUrl }
}

const pathOf = (url: string) => { try { return new URL(url).pathname } catch { return url } }

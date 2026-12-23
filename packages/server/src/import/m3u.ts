// Importing an M3U playlist.

import { M3uParser } from '@broadcastr/core/import/M3uParser'
import { isSeparator } from '@broadcastr/core/lib/contentFilter'
import {
  UNCATEGORIZED, type Source, type Channel, type Movie, type Series, type Episode,
} from '@broadcastr/core/types'
import { classifyM3u } from '@broadcastr/core/import/classify'
import { hash, fileExt, parseEpisodeTitle } from '@broadcastr/core/lib/util'
import { openSource } from '../net/fetch'
import { channelParams, movieParams, seriesParams, episodeParams } from '../db/rows'
import type { Db } from '../db/sqlite'
import { ItemIds } from './itemIds'
import { upserts, GroupCollector, GroupFilter, activeFilter, BATCH, hasAny, prune, type Reporter } from './shared'
import { importEvents } from './xmltv'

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
  const seenSeries = new Set<string>()
  let channels: Channel[] = []
  let movies: Movie[] = []
  const seriesMap = new Map<string, Series>()
  let newSeries: Series[] = []
  let episodes: Episode[] = []
  const epCount = new Map<string, number>()
  let num = 0
  let detectedEpg: string | undefined
  let total = 0
  let written = 0
  let lastGroupFlush = 0

  const flush = (final = false) => {
    const c = channels, m = movies, e = episodes, ns = newSeries
    channels = []; movies = []; episodes = []; newSeries = []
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
    if (final || Date.now() - lastGroupFlush > 2000) {
      lastGroupFlush = Date.now()
      groups.flush(db, final)
      tables.push('groups')
    }
    if (tables.length) report.changed(tables)
  }

  await new Promise<void>((resolve, reject) => {
    const parser = new M3uParser(opened.stream, opened.size)
    parser.throttle = async () => {
      if (channels.length + movies.length + episodes.length >= BATCH) {
        flush()
        // Let the event loop breathe between batches (progress messages, cancellation)
        await new Promise((r) => setImmediate(r))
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
            num: ++num,
            catchup: it.catchup,
            archiveDays: it.catchup?.days,
          })
          groups.add('live', group)
        } else if (kind === 'movie') {
          const id = ids.movies.take(`${sid}:m`, it.url)
          if (!id) continue
          const year = /\((\d{4})\)\s*$/.exec(title)?.[1]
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
          const ep = parseEpisodeTitle(title)
          const show = ep?.show || title
          const key = `${sid}:s:${hash(group + '|' + show.toLowerCase())}`
          if (!seriesMap.has(key)) {
            const s: Series = { id: key, sourceId: sid, name: show, group, poster: it.tvgLogo || undefined }
            seriesMap.set(key, s)
            newSeries.push(s)
            seenSeries.add(key)
            groups.add('series', group)
          }
          const n = (epCount.get(key) ?? 0) + 1
          epCount.set(key, n)
          const id = ids.episodes.take(key, it.url)
          if (!id) continue
          episodes.push({
            id, seriesKey: key, season: ep?.season ?? 1, episode: ep?.episode ?? n,
            title: ep?.rest || title, url: it.url, ext: fileExt(it.url) || undefined, image: it.tvgLogo || undefined,
          })
        }
      }
    })
    parser.on('progress', (p) => {
      report.progress({
        phase: 'Reading playlist',
        percent: Number.isFinite(p.percent) ? p.percent : undefined,
        detail: `${total.toLocaleString()} read · ${written.toLocaleString()} saved${filter.skipped ? ` · ${filter.skipped.toLocaleString()} filtered out` : ''}`,
      })
    })
    parser.on('done', () => {
      const had = !total && (['channels', 'movies', 'series'] as const).some((t) => hasAny(db, t, sid))
      if (had) { reject(new Error('The playlist came with nothing in it. What was there before is kept.')); return }
      try { flush(true); resolve() } catch (e) { reject(e) }
    })
    parser.on('error', reject)
  })

  report.progress({ phase: 'Cleaning up' })
  for (const x of Object.values(ids)) x.carryOver()
  // Episodes of these shows that weren't in this import
  const del = db.raw.prepare('DELETE FROM episodes WHERE id = ?')
  for (const key of seriesMap.keys()) {
    const stale = db.all<{ id: string }>(
      'SELECT id FROM episodes WHERE series_key = ?',
      key
    ).filter((r) => !ids.episodes.seen.has(r.id))
    if (stale.length) db.tx(() => { for (const r of stale) del.run(r.id) })
  }
  prune(db, 'channels', sid, ids.channels.seen)
  prune(db, 'movies', sid, ids.movies.seen)
  prune(db, 'series', sid, seenSeries)
  importEvents(db)
  report.changed(['channels', 'movies', 'series', 'groups', 'episodes', 'programmes', 'epg'])

  const counts = { live: groups.count('live'), movie: groups.count('movie'), series: groups.count('series') }
  report.patchSource({
    lastSync: Date.now(),
    counts: { ...source.counts, ...counts },
    status: undefined,
    epgUrl: source.epgUrl || detectedEpg,
    catalog: filter.catalog(),
    skipped: filter.skipped,
  })
  return { counts, epgUrl: source.epgUrl || detectedEpg }
}

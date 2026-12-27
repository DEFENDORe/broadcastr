// Import worker thread: parses playlists and guides and writes them to SQLite with its own
// connection, so a 300 MB playlist never stalls the main thread (which is busy serving streams).
// Also what only asks and may take seconds: what a provider offers, and a search in a big guide.

import { parentPort, workerData } from 'node:worker_threads'
import type { Source, EpgSource } from '@broadcastr/core/types'
import { Db } from '../db/sqlite'
import { programmesCalled, programmesWith, type Called } from '../data/guideWords'
import { importXtream, lookAtProvider } from './xtream'
import { importXmltv } from './xmltv'
import { importM3u } from './m3u'
import { onlyPublic, setUserAgent } from '../net/fetch'

export type WorkerJob =
  | { job: 'content', source: Source, filePath?: string }
  | { job: 'epg', epg: EpgSource & { filePath?: string }, keepDays?: number }
  | { job: 'look', source: Source }
  | { job: 'search', said: string, after: number, limit: number }
  | { job: 'called', asked: Called[], after: number }

export type WorkerMessage =
  | { type: 'progress', phase: string, percent?: number, detail?: string }
  | { type: 'changed', tables: string[] }
  | { type: 'patchSource', patch: Partial<Source> }
  | { type: 'patchEpg', patch: Partial<EpgSource> }
  | { type: 'done', result: unknown }
  | { type: 'error', message: string }

const { dbPath, userAgent } = workerData as { dbPath: string, userAgent: string }
setUserAgent(userAgent)
const post = (m: WorkerMessage) => parentPort!.postMessage(m)

parentPort!.on('message', (job: WorkerJob) => {
  // (an address somebody chose outside the home doesn't lead to its other devices)
  const of = job.job === 'epg' ? job.epg : 'source' in job ? job.source : undefined
  void onlyPublic.run(!!of?.publicOnly, () => work(job))
})

async function work (job: WorkerJob) {
  // Only asks the provider; nothing is written
  if (job.job === 'look') {
    await lookAtProvider(job.source).then(
      (result) => post({ type: 'done', result }),
      (e) => post({ type: 'error', message: e instanceof Error ? e.message : String(e) }),
    )
    return
  }
  const db = new Db(dbPath, { migrate: false })
  try {
    let result: unknown
    const base = {
      progress: (p: { phase: string, percent?: number, detail?: string }) => post({ type: 'progress', ...p }),
      changed: (tables: string[]) => post({ type: 'changed', tables }),
    }
    if (job.job === 'search') {
      result = programmesWith(db, job.said, job.after, job.limit)
    } else if (job.job === 'called') {
      result = programmesCalled(db, job.asked, job.after)
    } else if (job.job === 'content') {
      const report = { ...base, patchSource: (patch: Partial<Source>) => post({ type: 'patchSource', patch }) }
      result = job.source.type === 'xtream'
        ? await importXtream(db, job.source, report)
        : await importM3u(db, job.source, report, job.filePath)
    } else {
      result = await importXmltv(
        db,
        job.epg,
        { ...base, patchEpg: (patch) => post({ type: 'patchEpg', patch }) },
        { keepDays: job.keepDays }
      )
    }
    post({ type: 'done', result })
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  } finally {
    try { db.close() } catch { /* ignore */ }
  }
}

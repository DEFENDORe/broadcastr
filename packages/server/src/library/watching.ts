// Which folders are watched, and when a change in one has it scanned again. (Watching one folder is in watch.ts.)

import { extname } from 'node:path'
import { FolderWatch } from './watch'
import { IMAGE_EXT } from './names'
import type { MediaLibrary } from './library'

/** After a change: wait until nothing has happened for this long… (ms) */
const QUIET = 3000
/** …but no longer than this, for a folder in which something is always going on */
const PATIENCE = 60_000

interface Watched {
  watch: FolderWatch
  /** posters and .nfo files that came or changed since the last scan */
  touched: Set<string>
  timer?: ReturnType<typeof setTimeout>
  since?: number
}

/** A poster or .nfo: says something about the videos beside it */
const isBeside = (path: string) => ['nfo', ...IMAGE_EXT].includes(extname(path).slice(1).toLowerCase())

export class Watching {
  constructor (private readonly library: MediaLibrary) {}

  watched = new Map<string, Watched>()
  looking?: ReturnType<typeof setInterval>

  /** Is it told of changes as they happen? */
  isWatching (id: string) { return !!this.watched.get(id)?.watch.working }

  /** Starts or stops watching a library's folders, as it is set now */
  rewatch (id: string, wait = QUIET) {
    this.unwatch(id)
    const lib = this.library.get(id)
    if (!lib?.enabled || lib.watch === false) return
    const w: Watched = {
      touched: new Set(),
      watch: new FolderWatch(lib.paths,
        (path) => { if (isBeside(path)) w.touched.add(path); this.soon(id) },
        (message) => this.library.app.log('warn', `library ${lib.name}: ${message}`)),
    }
    this.watched.set(id, w)
    // (the watching itself starts with a look through the folders)
    this.soon(id, wait)
  }

  unwatch (id: string) {
    const w = this.watched.get(id)
    if (!w) return
    clearTimeout(w.timer)
    w.watch.close()
    this.watched.delete(id)
  }

  /** Every library is gone through as a whole now and then, also for metadata that couldn't be fetched before */
  scanStale () {
    for (const l of this.library.list()) {
      if (!l.enabled || (l.lastScan && Date.now() - l.lastScan < 6 * 3600_000)) continue
      void this.library.scan(l.id, true, true).catch(() => undefined)
    }
  }

  /** Looks through a library once things have been quiet for a moment */
  soon (id: string, wait = QUIET) {
    const w = this.watched.get(id)
    if (!w) return
    const now = Date.now()
    w.since ??= now
    clearTimeout(w.timer)
    w.timer = setTimeout(() => {
      w.since = undefined
      // (a scan is running: what changed meanwhile may have been behind it already)
      if (this.library.scanning.has(id)) { this.soon(id); return }
      void this.library.scan(id, true).catch((e) =>
        this.library.app.log('warn', `library ${this.library.get(id)?.name}: ${(e as Error).message}`))
    }, Math.max(0, Math.min(wait, w.since + Math.max(PATIENCE, wait) - now)))
    w.timer.unref?.()
  }
}

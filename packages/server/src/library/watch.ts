// Notices when something changes in a library's folders, so that new files turn up by themselves.
//
// macOS and Windows watch a folder with everything below it. Linux watches one folder at a time,
// so there each gets a watcher of its own, kept in step with the folders there are (`sync`, after
// every look through them). Network drives often say nothing at all: the library also looks for
// itself now and then (watching.ts), so nothing here has to be relied on.

import { watch, type FSWatcher } from 'node:fs'
import { basename, extname, join } from 'node:path'

/** Files that come and go without meaning anything for a library, or that are not finished yet */
const IGNORED = new Set([
  'srt', 'sub', 'idx', 'ass', 'ssa', 'vtt', 'txt', 'log', 'db', 'ini', 'tmp', 'temp', 'part', 'partial',
  'crdownload', 'download', '!qb', '!ut', 'aria2', 'torrent', 'nzb', 'par2', 'sfv',
])

/** Could a change to this have changed the library? (Folders often look like a file with an odd ending.) */
export function matters (path: string): boolean {
  const name = basename(path)
  if (name.startsWith('.') || name.startsWith('@') || name.startsWith('~')) return false
  return !IGNORED.has(extname(name).slice(1).toLowerCase())
}

export class FolderWatch {
  private watchers = new Map<string, FSWatcher>()
  private closed = false
  /** The system allows no more watchers: what is below some folders is only found by looking */
  private full = false
  private told = false

  constructor (
    private roots: string[],
    private onChange: (path: string) => void,
    private onProblem: (message: string) => void = () => undefined,
    private each = process.platform !== 'darwin' && process.platform !== 'win32',
  ) {}

  /** Is every folder it was given being watched? */
  get working () { return this.roots.every((r) => this.watchers.has(r)) && !this.full }

  /** Watches these folders from now on (`found`: all there are, the roots among them). Returns whether some are new. */
  sync (found: string[]): boolean {
    if (this.closed) return false
    const wanted = new Set(this.each ? found : this.roots.filter((r) => found.includes(r)))
    for (const dir of this.watchers.keys()) if (!wanted.has(dir)) this.drop(dir)
    this.full = false
    let added = false
    for (const dir of wanted) {
      if (this.watchers.has(dir)) continue
      if (this.add(dir)) added = true
      if (this.full) break
    }
    return added
  }

  private add (dir: string): boolean {
    try {
      const w = watch(dir, { recursive: !this.each, persistent: false }, (type, name) => {
        const path = name ? join(dir, String(name)) : dir
        // (a folder that went, or was replaced by one of the same name, has a dead watcher)
        if (this.each && type === 'rename' && path !== dir) this.drop(path)
        if (!name || matters(path)) this.onChange(path)
      })
      // The folder or its drive went away: looked for again at the next sync
      w.on('error', () => { this.drop(dir); this.onChange(dir) })
      this.watchers.set(dir, w)
      return true
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOSPC' || code === 'EMFILE') {
        this.full = true
        if (this.told) return false
        this.told = true
        this.onProblem(
          'this system allows no more folders to be watched, so some changes take up to 15 minutes to show (on Linux: raise fs.inotify.max_user_watches)'
        )
      }
      return false
    }
  }

  private drop (dir: string) {
    const w = this.watchers.get(dir)
    if (!w) return
    this.watchers.delete(dir)
    w.close()
  }

  close () {
    this.closed = true
    for (const dir of [...this.watchers.keys()]) this.drop(dir)
  }
}

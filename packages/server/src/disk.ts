// The server's own disk: what is said when it is full or can't be written to, and how much room there is on it.

import { statfsSync, statSync } from 'node:fs'

/** What went wrong with a file, in words (Node's own have the path in them). Undefined: it was something else. */
export function diskSays (e: unknown): string | undefined {
  const { code } = (e ?? {}) as NodeJS.ErrnoException
  if (code === 'ENOSPC' || code === 'EDQUOT') return "The server's disk is full."
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return "The server isn't allowed to write to one of its folders."
  }
  if (code === 'EIO') return "The server's disk can't be read or written. It may be failing, or have been unplugged."
  return undefined
}

/** How much is free where this folder is (bytes). Infinity: that can't be found out. */
export function freeOn (folder: string): number {
  try { const s = statfsSync(folder); return s.bavail * s.bsize } catch { return Infinity }
}

/** Are these two on the same disk? */
export function sameDisk (a: string, b: string): boolean {
  try { return statSync(a).dev === statSync(b).dev } catch { return false }
}

// What lies beside a video: its .nfo file, its poster and other pictures, and the signed addresses they are had at.

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HttpError } from '../http/router'
import { IMAGE_EXT, readNfo } from './names'
import type { MediaLibrary } from './library'

/** What is in each folder, in small letters → as it is written */
export type Listings = Map<string, Promise<Map<string, string>>>

export class Beside {
  constructor (private readonly library: MediaLibrary) {}

  async nfo (paths: string[]) {
    for (const p of paths) { try { return readNfo(await readFile(p, 'utf8')) } catch { /* next */ } }
    return undefined
  }

  /** poster.jpg / folder.jpg / <name>-poster.jpg, fanart / backdrop, <name>-thumb.jpg */
  async findImages (lists: Listings, dir: string, base: string, folderLevel = false) {
    // (each folder is listed once in a scan: a thousand films in one had it listed a thousand times)
    let list = lists.get(dir)
    if (!list) {
      list = readdir(dir).then((names) => new Map(names.map((n) => [n.toLowerCase(), n])), () => new Map())
      lists.set(dir, list)
    }
    const lower = await list
    const find = (stems: string[]) => {
      for (const s of stems) {
        for (const ext of IMAGE_EXT) {
          const hit = lower.get(`${s}.${ext}`.toLowerCase())
          if (hit) return this.fileUrl(join(dir, hit))
        }
      }
      return undefined
    }
    const b = base.toLowerCase()
    return {
      poster: find([
        ...(b ? [`${b}-poster`, `${b}`] : []),
        ...(folderLevel || b ? ['poster', 'folder', 'cover', 'default'] : []),
      ]),
      fanart: find([...(b ? [`${b}-fanart`, `${b}-backdrop`] : []), 'fanart', 'backdrop', 'background']),
      thumb: b ? find([`${b}-thumb`, b]) : undefined,
    }
  }

  /** Signed URL for a local image (clients can't read arbitrary server files) */
  fileUrl (path: string) {
    const p = Buffer.from(path).toString('base64url')
    return `/api/libimg?p=${p}&s=${this.library.app.auth.sign('img:' + p)}`
  }

  resolveImage (p: string, s: string) {
    if (!this.library.app.auth.verify('img:' + p, s)) throw new HttpError(403, 'Bad signature')
    return Buffer.from(p, 'base64url').toString()
  }
}

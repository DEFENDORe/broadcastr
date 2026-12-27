// What is in a library's folders: every video below them, without samples, extras and the pieces of a copied disc.
// It is careful with what seems gone: a drive that is off, a folder that can't be read, a link that leads nowhere
// for now. What is made of the files is in library.ts.

import { open, readdir, realpath, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { basename, extname, join, relative, sep } from 'node:path'
import type { Library } from '@broadcastr/core/types'
import { NOT_OURS, VIDEO_EXT, discOf, isSample } from './names'

/** A new file has to stay the same for this long, or it is still being copied */
const SETTLED = 2000

export interface KnownFile { path: string, item_id: string, size: number, mtime: number, names: number }
/**
 * What is in a library's folders. `lost`: folders that couldn't be read, so nothing is known about what is in them.
 * `gone`: folders that were listed a moment before and weren't there when they were opened
 */
interface Found {
  /** The library's folders as they really are, without the links in them */
  roots: string[]
  files: { path: string, root: string }[]
  dirs: string[]
  lost: string[]
  gone: string[]
  problem?: string
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const isUnder = (path: string, dir: string) => path.startsWith(dir.endsWith(sep) ? dir : dir + sep)
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code
const sameFile = (a: Stats, b: Stats) => a.size === b.size && a.mtimeMs === b.mtimeMs
/** Can it be read, and is anything in it? (a drive that is taken out often leaves its folder behind, empty) */
const hasSomething = (dir: string) => readdir(dir).then((names) => names.length > 0, () => false)
/** What is passed over: hidden, a system's own, or thrown away */
const isPassed = (name: string) => name.startsWith('.') || name.startsWith('@') || NOT_OURS.test(name)

/** `real`: this folder as it really is, and those it was come to from by a link: never gone into again from here */
async function walk (dir: string, root: string, found: Found, tv: boolean, real: string[], depth = 0) {
  if (depth > 8) return
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) {
    // (a folder that was removed just now is gone; any other may be back in a moment)
    if (depth && codeOf(e) === 'ENOENT') { found.gone.push(dir); return }
    found.lost.push(dir)
    if (!depth) found.problem = `${root} can't be reached. Its titles are kept until it is back.`
    return
  }
  found.dirs.push(dir)
  for (const e of entries) {
    if (isPassed(e.name)) continue
    const p = join(dir, e.name)
    const here = [join(real[0], e.name), ...real.slice(1)]
    const isVideo = VIDEO_EXT.has(extname(e.name).slice(1).toLowerCase())
    let is: { isDirectory (): boolean, isFile (): boolean } = e
    if (e.isSymbolicLink()) {
      try {
        is = await stat(p)
        const to = await realpath(p)
        // What is in the library's folders is found there; and a link to where it is itself never ends
        const isHere = (r: string) => isUnder(to, r) && !relative(r, to).split(sep).some(isPassed)
        if (found.roots.some((r) => to === r || isHere(r))) continue
        if (is.isDirectory() && real.some((r) => to === r || isUnder(r, to))) continue
        here.splice(0, 1, to, real[0])
      } catch {
        // (what it leads to isn't there now, such as a drive that is off: what is known of it stays)
        if (isVideo) found.files.push({ path: p, root })
        else found.lost.push(p)
        continue
      }
    }
    if (is.isDirectory()) await walk(p, root, found, tv, here, depth + 1)
    else if (is.isFile() && isVideo && !isSample(relative(root, p), tv)) found.files.push({ path: p, root })
  }
}

/** Everything in the library's folders */
export async function look (lib: Library, known: Map<string, KnownFile>, auto: boolean): Promise<Found> {
  const found: Found = { files: [], dirs: [], lost: [], gone: [], roots: [] }
  found.roots = await Promise.all(lib.paths.map((p) => realpath(p).catch(() => p)))
  for (const [i, root] of lib.paths.entries()) {
    await walk(root, root, found, lib.kind === 'tv', [found.roots[i]])
    // A folder that went while its library was looked through may be the drive going: then every folder after
    // it answers the same, and what is in those would be taken for deleted
    const went = found.gone.some((dir) => isUnder(dir, root)) && !found.lost.includes(root)
    if (went && !await hasSomething(root)) {
      found.lost.push(root)
      found.problem = `${root} can't be reached. Its titles are kept until it is back.`
    }
    // A drive that isn't connected is often an empty folder. Nobody asked for this scan, so
    // it doesn't take that for "everything was deleted"
    const empty = auto && !found.lost.includes(root) && !found.files.some((f) => isUnder(f.path, root))
    if (empty && [...known.keys()].some((p) => isUnder(p, root))) {
      found.lost.push(root)
      found.problem =
        `${root} is empty. Its titles are kept in case the drive isn't connected. If you removed them, press Scan.`
    }
  }
  return found
}

export async function statsOf (paths: string[]): Promise<Map<string, Stats | null>> {
  const out = new Map<string, Stats | null>()
  // (a few at a time: each is a round trip on a network drive)
  for (let i = 0; i < paths.length; i += 16) {
    await Promise.all(paths.slice(i, i + 16).map(async (p) => out.set(p, await stat(p).catch(() => null))))
  }
  return out
}

/**
 * A disc copied whole is one film in many pieces: the longest is the film (of a DVD, whose film is cut into
 * several, the first of them), and the others are left out.
 */
export function withoutPieces (found: Found, stats: Map<string, Stats | null>, known: Map<string, KnownFile>) {
  const discs = new Map<string, { files: string[], keep: string, size: number }>()
  const discAt = (f: Found['files'][number]) => {
    const disc = discOf(relative(f.root, f.path))
    return disc === undefined ? undefined : join(f.root, disc)
  }
  for (const f of found.files) {
    const at = discAt(f)
    if (at === undefined) continue
    const d = discs.get(at) ?? { files: [], keep: '', size: -1 }
    discs.set(at, d)
    d.files.push(f.path)
  }
  const sizeOf = (p: string) => stats.get(p)?.size ?? 0
  const partOf = (p: string) => /^vts_(\d+)_(\d)\.vob$/i.exec(basename(p))
  for (const d of discs.values()) {
    for (const p of d.files) {
      const part = partOf(p)
      // (what isn't a part of a film on a DVD is its menu)
      if (/\.vob$/i.test(p) && part?.[2] !== '1') continue
      const size = !part ? sizeOf(p) : d.files.filter((x) => partOf(x)?.[1] === part[1] && partOf(x)![2] !== '0')
        .reduce((n, x) => n + sizeOf(x), 0)
      if (size > d.size) { d.size = size; d.keep = p }
    }
  }
  found.files = found.files.filter((f) => {
    const d = discs.get(discAt(f) ?? '')
    if (!d?.keep) return true
    // (one that can't be looked at just now: its disc may be going, so nothing known is taken for a piece)
    return d.files.some((p) => !stats.get(p)) ? known.has(f.path) : f.path === d.keep
  })
}

/** Which of these files are still being written */
export async function unfinished (paths: string[], before: Map<string, Stats | null>): Promise<Set<string>> {
  const out = new Set<string>()
  if (!paths.length) return out
  await pause(SETTLED)
  const now = await statsOf(paths)
  for (const p of paths) {
    const a = before.get(p), b = now.get(p)
    if (!a || !b || !sameFile(a, b)) { out.add(p); continue }
    // Windows gives a file its full size at once, and keeps others out until the copy is done
    if (process.platform !== 'win32') continue
    try { await (await open(p, 'r')).close() } catch (e) { if (codeOf(e) === 'EBUSY') out.add(p) }
  }
  return out
}

// What has been read of a provider's film while it plays, kept on the disk: a skip into it then needs no
// provider, and a picture of a place in it can be made (stills.ts). Only what somebody read is here, as it was
// handed out (sendFilm.ts): nothing is fetched for the sake of having it. Some providers send a film little
// faster than it plays, and one that is asked for more than is watched takes that for a download.
//
// A file for each film, with holes where nothing was read, and a list of what is in it. Gone ten minutes after
// the film was last read, when there is too much of it, when the disk gets full, and when the server starts or
// stops. A film's address has the login in it: the file is named by a hash of it, and nothing here is logged.

import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, fstatSync, mkdirSync, openSync, read, readdirSync, rmSync, statfsSync, write, writeSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { drained } from '../http/router'

const GB = 1024 ** 3
/** All of it together, at most; and so much of the disk stays free whatever happens */
const ROOM = 20 * GB
const FREE = 5 * GB
/** Where the one byte is written that shows whether the disk leaves a hole before it */
const FAR = 16 * 1024 * 1024
/** Not read for this long (ms), a film goes */
const KEEP_FOR = 10 * 60_000
/** How often the disk is asked how full it is (bytes written in between) */
const LOOK_EVERY = 64 * 1024 * 1024

interface Kept {
  file: string
  fd: number
  /** How long the film is: one of another length at the same address is another film */
  size: number
  /** What is in the file: [from, to) each, in order, none touching the next */
  has: [number, number][]
  bytes: number
  used: number
  /** Reads and writes under way. The file is closed after the last: its number is given to the next file opened */
  busy: number
  gone?: boolean
  /**
   * The parts of the film that have played, in its own seconds, as the players say: of those there are pictures.
   * What is in the file is known in bytes, and where a second of a film is in it, only a player can tell.
   */
  times: [number, number][]
  /** The key in its address here, for ffmpeg (stills) */
  key: string
}

const films = new Map<string, Kept>()
const byKey = new Map<string, string>()
let dir = ''
/** Whether anything is kept at all (a setting, asked each time) */
let wanted = () => true
let full = false
/** Whether what is read now is kept: switched on, and room for it */
export const keepsFilms = () => !!dir && wanted() && !full
let sinceLook = 0
let tidying: ReturnType<typeof setInterval> | undefined

/** Where the files go. Whatever an earlier run left there is removed. False: nothing can be kept there. */
export function keepFilmsIn (folder: string, on: () => boolean = () => true): boolean {
  forgetAllKept()
  dir = folder
  wanted = on
  try {
    mkdirSync(dir, { recursive: true })
    for (const left of readdirSync(dir)) try { rmSync(join(dir, left), { force: true }) } catch { /* next start */ }
    if (!makesHoles(dir)) dir = ''
  } catch { dir = '' }
  clearInterval(tidying)
  tidying = setInterval(tidy, 60_000)
  tidying.unref?.()
  return !!dir
}

/**
 * Whether a file in this folder may have holes. Where it may not (NTFS unless it is asked for, exFAT, HFS+), a
 * film's index, read from its end before anything plays, costs the whole film in zeros: ten gigabytes of disk and of
 * writing for one film, none of which the limits here would count. Nothing is kept there.
 */
function makesHoles (folder: string): boolean {
  const file = join(folder, 'holes')
  let fd: number | undefined
  try {
    fd = openSync(file, 'w+')
    writeSync(fd, Buffer.from([1]), 0, 1, FAR)
    // (in blocks of 512 bytes, whatever the disk's own are)
    return fstatSync(fd).blocks * 512 < FAR / 2
  } catch {
    return false
  } finally {
    try { if (fd !== undefined) closeSync(fd) } catch { /* closed */ }
    try { rmSync(file, { force: true }) } catch { /* the next start removes it */ }
  }
}

/** The server is stopping, or starting: nothing is kept across that */
export function forgetAllKept () {
  for (const film of [...films.keys()]) forgetKept(film)
  clearInterval(tidying)
}

/** A recording needs the room: all of it goes, and nothing more is kept before the disk has been asked again */
export function giveRoom () {
  for (const film of [...films.keys()]) forgetKept(film)
  sinceLook = LOOK_EVERY
  full = true
}

/** It isn't wanted any more, or it isn't the same file any more (filmPieces.ts) */
export function forgetKept (film: string) {
  const k = films.get(film)
  if (!k) return
  films.delete(film)
  byKey.delete(k.key)
  k.gone = true
  if (!k.busy) shut(k)
  try { rmSync(k.file, { force: true }) } catch { /* the next start removes it */ }
}

const shut = (k: Kept) => { try { closeSync(k.fd) } catch { /* closed already */ } }
const done = (k: Kept) => { if (!--k.busy && k.gone) shut(k) }

const total = () => { let n = 0; for (const k of films.values()) n += k.bytes; return n }

function tidy () {
  const now = Date.now()
  for (const [key, p] of partly) if (now - p.made > 60_000) partly.delete(key)
  for (const [film, k] of films) if (now - k.used > KEEP_FOR || !wanted()) forgetKept(film)
  full = false
}

/** Makes room: the films read longest ago go first, never `but` */
function makeRoom (but: string) {
  let free = Infinity
  try { const s = statfsSync(dir); free = s.bavail * s.bsize } catch { /* unknown: go by what is kept */ }
  const others = [...films].filter(([film]) => film !== but).sort((a, b) => a[1].used - b[1].used)
  while ((total() > ROOM || free < FREE) && others.length) {
    const [film, k] = others.shift()!
    free += k.bytes
    forgetKept(film)
  }
  full = total() > ROOM || free < FREE
}

function entry (film: string, size: number): Kept | undefined {
  const have = films.get(film)
  if (have && have.size === size) return have
  if (have) forgetKept(film)
  if (!dir || !(size > 0)) return undefined
  const file = join(dir, createHash('sha1').update(film).digest('hex') + '.part')
  try {
    const key = randomBytes(16).toString('hex')
    const fd = openSync(file, 'w+')
    const k: Kept = { file, fd, size, has: [], bytes: 0, used: Date.now(), busy: 0, times: [], key }
    films.set(film, k)
    byKey.set(k.key, film)
    return k
  } catch {
    return undefined
  }
}

/** Puts [from, to) into the list, joined with what it touches. Returns how many bytes are new. */
export function addRange (has: [number, number][], from: number, to: number): number {
  let added = to - from
  let i = 0
  while (i < has.length && has[i][1] < from) i++
  let j = i
  while (j < has.length && has[j][0] <= to) {
    added -= Math.max(0, Math.min(to, has[j][1]) - Math.max(from, has[j][0]))
    from = Math.min(from, has[j][0])
    to = Math.max(to, has[j][1])
    j++
  }
  has.splice(i, j - i, [from, to])
  return added
}

/** How many bytes are there from `at` on, without a hole */
export function runFrom (has: [number, number][], at: number): number {
  for (const [from, to] of has) if (from <= at && at < to) return to - at
  return 0
}

/** Some of a film was handed to somebody: `data`, from byte `at` of a film `size` bytes long */
export function keepRead (film: string, size: number, at: number, data: Uint8Array) {
  if (!dir || !data.length || !wanted()) return
  const k = entry(film, size)
  if (!k) return
  k.used = Date.now()
  // (there already, as when it was read from here a moment ago)
  if (runFrom(k.has, at) >= data.length) return
  if (full) return
  sinceLook += data.length
  if (sinceLook > LOOK_EVERY || total() > ROOM) {
    sinceLook = 0
    makeRoom(film)
    if (full) return
  }
  // (told to be there only once it is: whoever reads it meanwhile gets it from the provider's reader, as before)
  k.busy++
  write(k.fd, data, 0, data.length, at, (err, n) => {
    done(k)
    if (err || n !== data.length || films.get(film) !== k) return
    k.bytes += addRange(k.has, at, at + data.length)
  })
}

/** Up to `max` bytes of a film from `at`, if they are here. Undefined: they aren't. */
export function readKept (film: string, size: number, at: number, max: number): Promise<Buffer | undefined> {
  const k = films.get(film)
  if (!k || k.size !== size || !wanted()) return Promise.resolve(undefined)
  const n = Math.min(max, runFrom(k.has, at))
  if (n <= 0) return Promise.resolve(undefined)
  k.used = Date.now()
  return new Promise((resolve) => {
    const into = Buffer.allocUnsafe(n)
    k.busy++
    read(k.fd, into, 0, n, at, (err, got) => {
      done(k)
      resolve(err || got !== n || films.get(film) !== k ? undefined : into)
    })
  })
}

/**
 * A player says which parts of a film it has played (seconds, from and to). Kept with the film, so that whoever
 * looks for a place in it later has pictures of them: after its page was opened again, or from another device.
 */
export function noteSeen (film: string, parts: unknown) {
  const k = films.get(film)
  if (!k || !Array.isArray(parts)) return
  for (const p of parts.slice(0, 50)) {
    const [from, to] = Array.isArray(p) ? p as unknown[] : []
    const ok = typeof from === 'number' && typeof to === 'number' && from >= 0 && to > from && to < 7 * 86400
    if (ok && k.times.length < 200) addRange(k.times, Math.floor(from), Math.ceil(to))
  }
}

/** …and those parts, for whoever starts to play it */
export const seenOf = (film: string): [number, number][] => (films.get(film)?.times ?? []).map(([a, b]) => [a, b])

// ---------------------------------------------------------------- For ffmpeg, to take a picture from
//
// ffmpeg reads a film by its address. This one gives it what is kept and nothing else: where a hole begins the
// answer breaks off, and what isn't there at all isn't found. The provider is never asked.

let port: Promise<number> | undefined

/**
 * Addresses that give a part of a film only: `most` bytes from one place on, and after that nothing more. (ffmpeg
 * takes the end for a fault, looks for a place to go on from just behind it, and would have the rest that way.)
 */
const partly = new Map<string, { film: string, most: number, made: number }>()

/** At least so much of a film is given where only a part of it is wanted (bytes) */
const LEAST = 32 * 1024 * 1024

/**
 * Where ffmpeg finds what is kept of a film, on this computer. Undefined: nothing is. `part`: it is to read no more
 * than this share of the film from any place on (0 to 1). It doesn't stop by itself: asked for the subtitles of the
 * next minute it went through all that was kept from there on, gigabytes, every few seconds.
 */
export async function keptAddress (film: string, part = 1): Promise<string | undefined> {
  const k = films.get(film)
  if (!k?.has.length) return undefined
  const at = await (port ??= listen()).catch(() => 0)
  // (the name of the file helps ffmpeg to tell what it is)
  const name = URL.canParse(film) ? new URL(film).pathname.split('/').pop() || 'film' : 'film'
  let { key } = k
  if (part < 1) {
    key = randomBytes(16).toString('hex')
    partly.set(key, { film, most: Math.ceil(Math.max(LEAST, k.size * part)), made: Date.now() })
  }
  return at ? `http://127.0.0.1:${at}/${key}/${name}` : undefined
}

function listen () {
  return new Promise<number>((resolve, reject) => {
    const server = createServer((req, res) => { void give(req, res) })
    server.on('error', (e) => { port = undefined; reject(e) })
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
    server.unref()
  })
}

async function give (req: IncomingMessage, res: ServerResponse) {
  const key = req.url?.split('/')[1] ?? ''
  const part = partly.get(key)
  const film = part?.film ?? byKey.get(key)
  const k = film === undefined ? undefined : films.get(film)
  if (film === undefined || !k) { res.writeHead(404).end(); return }
  const asked = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? 'bytes=0-'))
  const start = asked ? Number(asked[1]) : NaN
  if (!asked || start >= k.size) { res.writeHead(416, { 'content-range': `bytes */${k.size}` }).end(); return }
  if (!runFrom(k.has, start)) { res.writeHead(404).end(); return }
  const end = Math.min(asked[2] ? Number(asked[2]) + 1 : Infinity, k.size)
  res.writeHead(206, {
    'content-length': end - start,
    'content-range': `bytes ${start}-${end - 1}/${k.size}`,
    'accept-ranges': 'bytes',
  })
  if (req.method === 'HEAD') { res.end(); return }
  const stop = start + (part?.most ?? Infinity)
  for (let at = start; at < end && !res.destroyed;) {
    if (at >= stop) partly.delete(key)
    const data = at >= stop ? undefined : await readKept(film, k.size, at, Math.min(end - at, 256 * 1024))
    // (a hole, or as much as was wanted: less than was promised must not look like all of it)
    if (!data) { res.destroy(); return }
    at += data.length
    if (!res.write(data)) await drained(res)
  }
  res.end()
}

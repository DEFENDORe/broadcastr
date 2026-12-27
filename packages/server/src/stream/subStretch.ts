// The subtitles of the next minute of a film on this computer. In a Matroska file they lie between the pictures, so
// ffmpeg asked for all of them reads the whole file: gone on with at an hour and a half, a big film had none for
// minutes, and its own disk was busy with that meanwhile. So a player asks for a stretch at a time (vod.ts), and
// ffmpeg reads the file from here, where it ends once that stretch is over: it has no way of its own to stop there,
// as it only learns how far it has come from the next subtitle, which may be the last of the film.

import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename } from 'node:path'
import { parseRange } from '../http/router'
import { placeOf } from './probe'

/** So much of the film at a time (seconds) */
export const STRETCH = 60
/** The last picture to start on is further than this before the end of a stretch (s): that is the end of the film */
const LAST = 30

interface Part { file: string, size: number, end: number }
/** By the key in their address here, which nobody can guess */
const parts = new Map<string, Part>()
let port: Promise<number> | undefined

/** `address`: for ffmpeg, until `done`. `to`: how far into the film it goes (s) */
export interface Stretch { address: string, to: number, done: () => void }

/** The stretch of a file from `from` seconds on. Undefined: the file can't be read. */
export async function stretchOf (file: string, from: number, duration?: number): Promise<Stretch | undefined> {
  const size = (await stat(file).catch(() => undefined))?.size
  if (!size) return undefined
  const to = from + STRETCH
  const whole = !!duration && to >= duration
  const place = whole ? undefined : await placeOf(file, to)
  const inside = place && place.at > to - LAST ? place : undefined
  // (where the file doesn't say, and isn't at its end: about as far as that is into it, and some more)
  const guess = !whole && !place && duration ? Math.min(size, size * (to / duration) * 1.3 + 32 * 1024 * 1024) : size
  const at = await (port ??= listen()).catch(() => 0)
  if (!at) return undefined
  const key = randomBytes(16).toString('hex')
  parts.set(key, { file, size, end: Math.floor(inside?.pos ?? guess) })
  return {
    // (the name of the file helps ffmpeg to tell what it is)
    address: `http://127.0.0.1:${at}/${key}/${encodeURIComponent(basename(file))}`,
    to: inside?.at ?? to,
    done: () => { parts.delete(key) },
  }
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
  const part = parts.get(req.url?.split('/')[1] ?? '')
  if (!part) { res.writeHead(404).end(); return }
  const { file, size } = part
  const range = parseRange(req.headers.range ?? 'bytes=0-', size)
  if (!range || range === 'invalid') { res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return }
  res.writeHead(206, {
    'content-length': range.end - range.start + 1,
    'content-range': `bytes ${range.start}-${range.end}/${size}`,
    'accept-ranges': 'bytes',
  })
  // (what comes after the stretch is only asked for by itself: the index, at the end of most files)
  const last = range.start < part.end ? Math.min(range.end, part.end - 1) : range.end
  const rs = createReadStream(file, { start: range.start, end: last })
  res.on('close', () => rs.destroy())
  try {
    // (each bit is on its way before the next is read, the last one too before the connection is broken off)
    for await (const data of rs) await new Promise((sent) => res.write(data, sent))
  } catch { res.destroy(); return /* ffmpeg has gone, or the drive has */ }
  // Less than was promised must not look like all of it
  if (last === range.end) { res.end(); return }
  // (and then it is over: ffmpeg would look for a place to go on from just behind it, and have the rest that way)
  for (const [key, p] of parts) if (p === part) parts.delete(key)
  res.destroy()
}

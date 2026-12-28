// The small picture shown while looking for a place in a film: one frame, taken from the file when
// somebody asks for it. Nothing is prepared beforehand (a library would keep a server busy for days)
// and nothing is written to disk: the last few hundred are kept in memory.
//
// Only for what this server can read without a provider connection: your own files, media servers,
// recordings, the buffer behind a live channel, and what is kept of a provider's film while it plays
// (filmKept.ts).

import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { askingAs, ff } from './ffmpeg'
import { findRandomAccess } from '@broadcastr/core/lib/keyframe'
import { TS } from './ts'

/** What to take the frame from: a place in a file, or a piece of a transport stream */
export type From = { input: string, at: number, hdr?: boolean, userAgent?: string } | { piece: Buffer }

/** Enough of a stream to hold a whole frame after the place, and one to start on before it */
const BEFORE = 4 * 1024 * 1024
const AFTER = 3 * 1024 * 1024
/** The tables that say what is in a stream come round a few times a second: start this far before the frame */
const TABLES = 768 * 1024

const WIDTH = 400
const KEEP = 24 * 1024 * 1024
const TIME_LIMIT = 10_000
/** (a third would mostly slow the first two down: they read from the same disk) */
const AT_ONCE = 2

interface Waiting { start: () => void, signal: AbortSignal }

export class Stills {
  private kept = new Map<string, Buffer>()
  private size = 0
  private making = new Map<string, Promise<Buffer | null>>()
  private busy = 0
  private waiting: Waiting[] = []

  /** The frame known as `key`. Null: it can't be had, or nobody waits for it any more. Never throws. */
  async get (key: string, from: () => Promise<From | null> | From | null, signal: AbortSignal): Promise<Buffer | null> {
    const have = this.kept.get(key)
    if (have) {
      this.kept.delete(key)
      this.kept.set(key, have)
      return have
    }
    const running = this.making.get(key)
    if (running) return running
    if (!await this.turn(signal)) return null
    const job = this.make(key, from).finally(() => {
      this.making.delete(key)
      this.busy--
      this.next()
    })
    this.making.set(key, job)
    return job
  }

  /** The newest wish goes first: it is where the pointer is now. False: its asker has gone. */
  private turn (signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false)
    if (this.busy < AT_ONCE) {
      this.busy++
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const gone = () => {
        this.waiting = this.waiting.filter((w) => w !== entry)
        resolve(false)
      }
      const entry: Waiting = {
        signal,
        start: () => {
          signal.removeEventListener('abort', gone)
          this.busy++
          resolve(true)
        },
      }
      signal.addEventListener('abort', gone, { once: true })
      this.waiting.push(entry)
    })
  }

  private next () {
    if (this.busy < AT_ONCE) this.waiting.pop()?.start()
  }

  private async make (key: string, from: () => Promise<From | null> | From | null): Promise<Buffer | null> {
    const what = await Promise.resolve().then(from).catch(() => null)
    const picture = what && ff().ok ? await frame(what) : null
    if (!picture) return null
    this.kept.set(key, picture)
    this.size += picture.length
    for (const [old, b] of this.kept) {
      if (this.size <= KEEP) break
      this.kept.delete(old)
      this.size -= b.length
    }
    return picture
  }
}

function frame (from: From): Promise<Buffer | null> {
  const piece = 'piece' in from
  // Only whole pictures are decoded (the rest need the ones before them): the one at the place or just before it
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-threads', '1', '-skip_frame', 'nokey']
  if (piece) args.push('-f', 'mpegts', '-i', 'pipe:0')
  else {
    if (/^https?:/i.test(from.input)) {
      args.push('-user_agent', from.userAgent || 'VLC/3.0.20 LibVLC/3.0.20', '-rw_timeout', '8000000')
    }
    args.push('-noaccurate_seek', '-ss', from.at.toFixed(3), '-i', from.input)
  }
  // Pictures with a wide range of light come out grey on a plain one: a plain push back is near enough at this size
  const look = !piece && from.hdr ? ',eq=contrast=1.35:saturation=1.7' : ''
  args.push(
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-frames:v',
    '1',
    '-vf',
    `scale=${WIDTH}:trunc(${WIDTH}/dar/2)*2:flags=fast_bilinear${look},format=yuvj420p`
  )
  args.push('-c:v', 'mjpeg', '-q:v', '6', '-f', 'image2pipe', 'pipe:1')
  return new Promise((resolve) => {
    const p = spawn(ff().ffmpeg, askingAs(args), {
      stdio: [piece ? 'pipe' : 'ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const parts: Buffer[] = []
    const timer = setTimeout(() => p.kill('SIGKILL'), TIME_LIMIT)
    p.stdout!.on('data', (d: Buffer) => parts.push(d))
    p.on('error', () => { clearTimeout(timer); resolve(null) })
    p.on('close', () => { clearTimeout(timer); resolve(parts.length ? Buffer.concat(parts) : null) })
    if (piece) {
      // (it stops reading once it has its frame)
      p.stdin!.on('error', () => undefined)
      p.stdin!.end(from.piece)
    }
  })
}

/** The piece of a transport stream with the frame at `offset` in it. `read` gives bytes from a place in the stream. */
export async function pieceAt (
  offset: number,
  start: number,
  read: (from: number, length: number) => Promise<Buffer | null> | Buffer | null
): Promise<From | null> {
  const place = offset - offset % TS
  const from = Math.max(start, place - Math.floor(BEFORE / TS) * TS)
  const data = await read(from, place - from + AFTER)
  if (!data || data.length < TS) return null
  const key = findRandomAccess(data, Math.floor((place - from) / TS))
  // (a stream that doesn't mark where a picture can start: ffmpeg finds one)
  const first = key < 0 ? 0 : Math.max(0, key - Math.floor(TABLES / TS))
  return { piece: data.subarray(first * TS) }
}

/** The same, from a recording: a moment is as far into the file as it is into the programme, as in the player */
export async function recordingAt (file: string, fraction: number): Promise<From | null> {
  const f = await open(file, 'r')
  try {
    const { size } = await f.stat()
    return await pieceAt(Math.floor(Math.max(0, Math.min(1, fraction)) * size), 0, async (from, length) => {
      const b = Buffer.allocUnsafe(Math.min(length, size - from))
      const { bytesRead } = await f.read(b, 0, b.length, from)
      return b.subarray(0, bytesRead)
    })
  } finally {
    await f.close()
  }
}

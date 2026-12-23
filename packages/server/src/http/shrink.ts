// Pictures at the size they are shown. Providers hand out posters of several thousand pixels and
// logos of a few megabytes; a TV, a phone or a console would have to unpack every one of them in full
// only to draw it the size of a stamp. The server does that once, with ffmpeg, and keeps the result.
//
// Pictures come from strangers, so what ffmpeg is given is settled here: the file is only passed on
// when its first bytes are those of a JPEG, PNG or WebP of a sane size, and ffmpeg is told which of
// those it is and gets it through a pipe. It never opens an address or a file because of it.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { ff } from '../stream/ffmpeg'

/** The widths on offer. A fixed few, so one picture can't fill the cache in a hundred sizes. */
export const WIDTHS = [160, 320, 480, 800, 1280]
/** Only worth it when the picture is this much wider than asked for */
const WORTH = 1.3
const MOST_PIXELS = 80_000_000
const TIME_LIMIT = 10_000
const AT_ONCE = Math.min(4, Math.max(1, availableParallelism() >> 1))

export interface Measured {
  kind: 'jpeg' | 'png' | 'webp'
  width: number
  height: number
  /** parts of it may be see-through */
  clear: boolean
}

/**
 * What a picture is, from its own first bytes (what its sender called it counts for nothing). Null: not one we
 * shrink.
 */
export function measure (b: Buffer): Measured | null {
  try {
    if (b.length > 30 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') {
      // (2: plain colour. The other types can have see-through parts)
      return { kind: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20), clear: b[25] !== 2 }
    }
    if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return webp(b)
    if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b)
  } catch { /* cut short */ }
  return null
}

function webp (b: Buffer): Measured | null {
  switch (b.toString('latin1', 12, 16)) {
    case 'VP8 ':
      return { kind: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff, clear: false }
    case 'VP8L': {
      const n = b.readUInt32LE(21)
      return { kind: 'webp', width: (n & 0x3fff) + 1, height: ((n >> 14) & 0x3fff) + 1, clear: true }
    }
    // (a moving one is left alone)
    case 'VP8X':
      return b[20] & 2
        ? null
        : { kind: 'webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1, clear: !!(b[20] & 16) }
    default: return null
  }
}

function jpeg (b: Buffer): Measured | null {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const mark = b[i + 1]
    // The size is in the frame header: C0 to CF, but for the three of those that are tables
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) {
      // (four colours is for print, and comes out wrong)
      return b[i + 9] === 4
        ? null
        : { kind: 'jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7), clear: false }
    }
    // A photo that says "turn me" would lose that note
    if (mark === 0xe1 && b.toString('latin1', i + 4, i + 8) === 'Exif' && turned(b.subarray(i + 10))) return null
    i += 2 + b.readUInt16BE(i + 2)
  }
  return null
}

function turned (t: Buffer): boolean {
  const little = t.toString('latin1', 0, 2) === 'II'
  const u16 = (at: number) => little ? t.readUInt16LE(at) : t.readUInt16BE(at)
  const first = little ? t.readUInt32LE(4) : t.readUInt32BE(4)
  for (let n = 0; n < u16(first); n++) {
    const at = first + 2 + n * 12
    if (u16(at) === 0x0112) return u16(at + 8) > 1
  }
  return false
}

/** A picture that couldn't be made smaller is tried again after this long (ms) */
const TRY_AGAIN = 5 * 60_000

export class Shrinker {
  private running = new Map<string, Promise<{ file: string, type: string } | null>>()
  /** Already small, or not to be had smaller: not looked at again until the server restarts */
  private asIs = new Set<string>()
  /** Couldn't be made smaller just then, and when that was */
  private failed = new Map<string, number>()
  private busy = 0
  private waiting: (() => void)[] = []

  /** `dir`: where the small copies are kept, with the other cached pictures */
  constructor (private dir: string) {}

  /** The small copy, if there is one already */
  ready (key: string, width: number) {
    const file = join(this.dir, `${key}-${width}`)
    return existsSync(file + '.type') ? { file, type: readFileSync(file + '.type', 'utf8') } : null
  }

  /** A copy `width` wide, kept under `key`. Null: use the picture as it is. Never throws. */
  async shrink (
    key: string,
    width: number,
    picture: () => Promise<Buffer>
  ): Promise<{ file: string, type: string } | null> {
    const name = `${key}-${width}`
    const hit = this.ready(key, width)
    if (hit) return hit
    if (this.asIs.has(name) || Date.now() - (this.failed.get(name) ?? 0) < TRY_AGAIN) return null
    let job = this.running.get(name)
    if (!job) {
      job = this.make(name, width, picture).then((r) => {
        if (this.asIs.size > 50_000) this.asIs.clear()
        if (!r) this.asIs.add(name)
        return r
      }).catch(() => {
        // (the server was busy, or the disk full: another time it may well work)
        if (this.failed.size > 5000) this.failed.clear()
        this.failed.set(name, Date.now())
        return null
      }).finally(() => this.running.delete(name))
      this.running.set(name, job)
    }
    return job
  }

  private async make (name: string, width: number, picture: () => Promise<Buffer>) {
    if (!ff().ok) throw new Error('No ffmpeg yet')
    // A few at a time: a page of posters asks for fifty in one go. (They wait before they are read, not after: some
    // are 12 MB, and a hundred of those waited in memory.)
    if (this.busy >= AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve))
    this.busy++
    try {
      const whole = await picture()
      const m = measure(whole)
      if (!m || m.width < width * WORTH || m.width * m.height > MOST_PIXELS || !m.height) return null
      const small = await convert(whole, m, width)
      const file = join(this.dir, name)
      // (under its own name only when it is complete: another request may be looking)
      await writeFile(file + '.part', small)
      await rename(file + '.part', file)
      const type = m.clear ? 'image/png' : 'image/jpeg'
      await writeFile(file + '.type', type)
      return { file, type }
    } finally {
      this.busy--
      this.waiting.shift()?.()
    }
  }
}

function convert (whole: Buffer, m: Measured, width: number): Promise<Buffer> {
  const out = m.clear ? ['-c:v', 'png', '-pix_fmt', 'rgba'] : ['-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p']
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    m.kind + '_pipe',
    '-i',
    'pipe:0',
    '-frames:v',
    '1',
    '-vf',
    `scale=${width}:-1:flags=area`,
    ...out,
    '-f',
    'image2pipe',
    'pipe:1',
  ]
  return new Promise((resolve, reject) => {
    const p = spawn(ff().ffmpeg, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const parts: Buffer[] = []
    const timer = setTimeout(() => p.kill('SIGKILL'), TIME_LIMIT)
    p.stdout.on('data', (d: Buffer) => parts.push(d))
    p.on('error', (e) => { clearTimeout(timer); reject(e) })
    p.on('close', (code) => {
      clearTimeout(timer)
      const small = Buffer.concat(parts)
      if (code === 0 && small.length) resolve(small)
      else reject(new Error('The picture could not be made smaller'))
    })
    // (it may stop reading before the end)
    p.stdin.on('error', () => undefined)
    p.stdin.end(whole)
  })
}

/** Reads a kept picture */
export const pictureFile = (file: string) => () => readFile(file)

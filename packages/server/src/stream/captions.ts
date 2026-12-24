// Closed captions of a live channel. North American channels carry them inside the picture's data: two bytes
// with each picture (an SEI message in H.264 and HEVC, "user data" in MPEG-2), which no browser reads. This finds
// them in the channel's MPEG-TS as it lies in the tuner's buffer, puts them in the order the pictures are shown
// (they come in the order they are decoded), and says what is on the caption screen and from when
// (core/src/lib/cea608.ts). Only read while somebody has captions on, from where that viewer is.

import { Cea608 } from '@broadcastr/core/lib/cea608'
import { SYNC, TS } from './ts'

export interface CaptionEvent {
  /** The stream's own time (ms) from which the screen is as `text` says ('' : empty) */
  pts: number
  text: string
}

/** Pictures are held back until this many later ones have come: then none before them is still on its way */
const HOLD = 6

/** "GA94" and the mark of caption data after it: what every broadcaster's caption message begins with */
const GA94 = [0x47, 0x41, 0x39, 0x34, 0x03]

/** The pairs of bytes in a caption message from `at` (after "GA94"…) on: only those of the first field */
function pairsIn (b: Uint8Array, at: number, out: [number, number][]) {
  if (at >= b.length || !(b[at] & 0x40)) return
  const count = b[at] & 0x1f
  for (let i = 0, p = at + 2; i < count && p + 2 < b.length; i++, p += 3) {
    // (valid, and of the first field: the second carries other services)
    if ((b[p] & 0x07) === 0x04) out.push([b[p + 1], b[p + 2]])
  }
}

/** What a picture's data has of captions: looked for in each message it begins with */
function captionsOf (unit: Uint8Array, codec: string): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i + 4 < unit.length; i++) {
    if (unit[i] !== 0 || unit[i + 1] !== 0 || unit[i + 2] !== 1) continue
    const kind = unit[i + 3]
    const head = codec === 'hevc' ? 2 : 1
    const message = codec === 'mpeg2video' ? kind === 0xb2
      : codec === 'hevc' ? ((kind >> 1) & 0x3f) === 39 : (kind & 0x1f) === 6
    if (!message) { i += 2; continue }
    // To the next start, without the bytes (00 00 03) that keep what is inside from looking like one
    const body: number[] = []
    let p = i + 3 + head
    for (; p < unit.length; p++) {
      if (unit[p] === 1 && unit[p - 1] === 0 && unit[p - 2] === 0 && p - 2 >= i + 3 + head) { body.length -= 2; break }
      if (unit[p] === 3 && unit[p - 1] === 0 && unit[p - 2] === 0 && p - 2 >= i + 3 + head) continue
      body.push(unit[p])
    }
    const bytes = Uint8Array.from(body)
    if (codec === 'mpeg2video') {
      if (GA94.every((v, k) => bytes[k] === v)) pairsIn(bytes, 5, out)
    } else {
      // A row of messages, each with its kind and its length: the one of kind 4 from the US (0xB5 0x00 0x31)
      for (let at = 0; at + 2 < bytes.length;) {
        let type = 0
        while (bytes[at] === 0xff) { type += 255; at++ }
        type += bytes[at++]
        let size = 0
        while (bytes[at] === 0xff) { size += 255; at++ }
        size += bytes[at++]
        if (type === 4 && bytes[at] === 0xb5 && bytes[at + 1] === 0 && bytes[at + 2] === 0x31
          && GA94.every((v, k) => bytes[at + 3 + k] === v)) pairsIn(bytes.subarray(at, at + size), 8, out)
        at += size
      }
    }
    i = p - 1
  }
  return out
}

export class CaptionReader {
  private screen = new Cea608()
  /** What didn't fill a packet yet */
  private rest: Uint8Array = new Uint8Array(0)
  /** The picture that is being put together, and its time */
  private parts: Uint8Array[] = []
  private pts: number | undefined
  /** Pictures with captions, waiting for those that are shown before them */
  private held: { pts: number, pairs: [number, number][] }[] = []

  constructor (private pid: number, private codec: string) {}

  private picture (out: CaptionEvent[]) {
    if (this.pts !== undefined && this.parts.length) {
      const pairs = captionsOf(Buffer.concat(this.parts), this.codec)
      if (pairs.length) {
        this.held.push({ pts: this.pts, pairs })
        this.held.sort((a, b) => a.pts - b.pts)
      }
    }
    this.parts = []
    while (this.held.length > HOLD) this.show(this.held.shift()!, out)
  }

  private show (p: { pts: number, pairs: [number, number][] }, out: CaptionEvent[]) {
    for (const [a, b] of p.pairs) {
      const text = this.screen.push(a, b)
      if (text !== undefined) out.push({ pts: Math.round(p.pts), text })
    }
  }

  /** More of the channel, as it lies in the buffer (it may begin and end anywhere) */
  push (chunk: Uint8Array): CaptionEvent[] {
    const out: CaptionEvent[] = []
    const buf = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk
    let o = 0
    for (; o + TS <= buf.length; o += TS) {
      if (buf[o] !== SYNC) {
        // (out of step: on to where three packets line up)
        let next = o + 1
        while (next + 2 * TS < buf.length && !(buf[next] === SYNC && buf[next + TS] === SYNC)) next++
        if (next + 2 * TS >= buf.length) { o = next; break }
        o = next - TS
        continue
      }
      if ((((buf[o + 1] & 0x1f) << 8) | buf[o + 2]) !== this.pid || !(buf[o + 3] & 0x10)) continue
      let p = o + 4 + (buf[o + 3] & 0x20 ? 1 + buf[o + 4] : 0)
      if (p >= o + TS) continue
      if (buf[o + 1] & 0x40) {
        // A picture begins: the one before it is whole
        this.picture(out)
        this.pts = undefined
        if (buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1 && p + 9 <= o + TS) {
          if (buf[p + 7] & 0x80 && p + 14 <= o + TS) {
            // 33 bits, so sums and not shifts
            this.pts = ((buf[p + 9] & 0x0e) * 536870912 + buf[p + 10] * 4194304 + (buf[p + 11] & 0xfe) * 16384
              + buf[p + 12] * 128 + (buf[p + 13] >> 1)) / 90
          }
          p += 9 + buf[p + 8]
        }
      }
      if (p < o + TS) this.parts.push(buf.subarray(p, o + TS).slice())
    }
    this.rest = buf.subarray(o).slice()
    return out
  }

  /** Nothing more comes for now: what was held back is shown */
  end (): CaptionEvent[] {
    const out: CaptionEvent[] = []
    this.picture(out)
    for (const p of this.held.splice(0)) this.show(p, out)
    return out
  }
}

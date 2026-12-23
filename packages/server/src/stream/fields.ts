// Whether a channel's H.264 picture comes as fields (interlaced), read from the stream itself. Nothing else
// says so before ffmpeg has begun, and by then it is settled who decodes it: the graphics chip is only
// relied on for whole pictures.

import { SYNC, TS, findSync, parsePmt } from './ts'

/** Profiles whose parameter set says more about the picture before it comes to the point */
const HIGH = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135])
/** What everything in the picture's data begins with */
const START = Buffer.from([0, 0, 1])

/** What a parameter set says, from its profile on: true for fields, undefined when it breaks off first */
function saysFields (set: Uint8Array): boolean | undefined {
  // Without the bytes (00 00 03) that keep anything inside from looking like a start
  const b: number[] = []
  for (let i = 0; i < set.length; i++) {
    if (i < 2 || set[i] !== 3 || set[i - 1] || set[i - 2]) b.push(set[i])
  }
  let at = 24
  const bit = () => { const v = (b[at >> 3] >> (7 - (at & 7))) & 1; at++; return v }
  /** A number of no fixed length: as many noughts as it has bits after the one */
  const number = () => {
    let noughts = 0
    while (noughts < 32 && !bit()) noughts++
    let v = 0
    for (let i = 0; i < noughts; i++) v = v * 2 + bit()
    return v + 2 ** noughts - 1
  }
  const signed = () => { const n = number(); return n & 1 ? (n + 1) / 2 : -n / 2 }
  number()
  if (HIGH.has(b[0])) {
    const colour = number()
    if (colour === 3) bit()
    number(); number(); bit()
    // Tables of its own: only how long they are matters here
    if (bit()) {
      for (let table = 0; table < (colour === 3 ? 12 : 8); table++) {
        if (!bit()) continue
        let last = 8
        let next = 8
        for (let i = 0; i < (table < 6 ? 16 : 64); i++) {
          if (next) next = (last + signed() + 256) % 256
          last = next || last
        }
      }
    }
  }
  number()
  const order = number()
  if (order === 0) number()
  else if (order === 1) {
    bit(); number(); number()
    for (let n = Math.min(number(), 255); n > 0; n--) number()
  }
  number(); bit(); number(); number()
  const whole = bit()
  return at > b.length * 8 ? undefined : !whole
}

/**
 * Does the H.264 video in this piece of MPEG-TS come as fields? It says so with every keyframe, so the
 * piece should begin at one. Undefined: there is no H.264 in it, or it doesn't say here.
 */
export function h264Fields (buf: Uint8Array): boolean | undefined {
  const pid = parsePmt(buf)?.find((s) => s.codec === 'h264')?.pid
  if (pid === undefined) return undefined
  // What its packets hold, in one piece: a parameter set may run over from one into the next
  const parts: Uint8Array[] = []
  for (let o = findSync(buf); o + TS <= buf.length; o += TS) {
    if (buf[o] !== SYNC || (((buf[o + 1] & 0x1f) << 8) | buf[o + 2]) !== pid || !(buf[o + 3] & 0x10)) continue
    const from = o + 4 + (buf[o + 3] & 0x20 ? 1 + buf[o + 4] : 0)
    if (from < o + TS) parts.push(buf.subarray(from, o + TS))
  }
  const video = Buffer.concat(parts)
  for (let i = video.indexOf(START); i >= 0; i = video.indexOf(START, i + 3)) {
    // (a parameter set is kind 7 of what there is)
    if ((video[i + 3] & 0x9f) !== 7) continue
    const said = saysFields(video.subarray(i + 4, i + 4 + 2048))
    if (said !== undefined) return said
  }
  return undefined
}

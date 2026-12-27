// MPEG-TS helpers: packet sync and what the PMT says is inside. (Keyframes: core/src/lib/keyframe.ts.)

export const TS = 188
export const SYNC = 0x47

/** First offset where sync bytes line up for 3 packets, or -1. */
export function findSync (buf: Uint8Array): number {
  for (let i = 0; i + TS * 2 < buf.length; i++) {
    if (buf[i] === SYNC && buf[i + TS] === SYNC && buf[i + TS * 2] === SYNC) return i
  }
  return -1
}

export interface PmtStream {
  pid: number
  type: number
  codec: string
  /** The language it says it is in (three letters), if any */
  lang?: string
}

const CODEC_BY_TYPE: Record<number, string> = {
  0x01: 'mpeg1video',
  0x02: 'mpeg2video',
  0x1b: 'h264',
  0x24: 'hevc',
  0x10: 'mpeg4',
  0x42: 'cavs',
  0xd1: 'dirac',
  0x33: 'vvc',
  0x03: 'mp2',
  0x04: 'mp2',
  0x0f: 'aac',
  0x11: 'aac_latm',
  0x81: 'ac3',
  0x87: 'eac3',
  0x82: 'dts',
  0x85: 'dts',
  0x8a: 'dts',
  0x80: 'pcm_bluray',
  0x06: 'private',
  0x15: 'id3',
  0x86: 'scte35',
}
const VIDEO = new Set(['mpeg1video', 'mpeg2video', 'h264', 'hevc', 'mpeg4', 'cavs', 'dirac', 'vvc'])
const AUDIO = new Set(['mp2', 'aac', 'aac_latm', 'ac3', 'eac3', 'dts', 'pcm_bluray', 'opus'])

/**
 * Finds the PAT and first PMT in a chunk of TS and lists its elementary streams.
 * Private streams (type 0x06) are identified by their descriptors (AC-3 0x6a, E-AC-3 0x7a, DTS 0x7b,
 * Opus/registration).
 */
export function parsePmt (buf: Uint8Array): PmtStream[] | null {
  let pmtPid = -1
  const start = findSync(buf)
  if (start < 0) return null
  const section = (o: number) => {
    const pusi = buf[o + 1] & 0x40
    if (!pusi) return -1
    const afc = (buf[o + 3] >> 4) & 0x3
    let p = o + 4
    if (afc & 0x2) p += 1 + buf[o + 4]
    if (!(afc & 0x1)) return -1
    return p + 1 + buf[p] // pointer field
  }
  for (let o = start; o + TS <= buf.length; o += TS) {
    if (buf[o] !== SYNC) continue
    const pid = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2]
    if (pid === 0 && pmtPid < 0) {
      const p = section(o)
      if (p < 0 || buf[p] !== 0x00) continue
      const len = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2]
      for (let q = p + 8; q + 4 <= p + 3 + len - 4 && q + 4 <= o + TS; q += 4) {
        const prog = (buf[q] << 8) | buf[q + 1]
        if (prog !== 0) { pmtPid = ((buf[q + 2] & 0x1f) << 8) | buf[q + 3]; break }
      }
    } else if (pmtPid >= 0 && pid === pmtPid) {
      const p = section(o)
      if (p < 0 || buf[p] !== 0x02) continue
      const len = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2]
      const end = Math.min(p + 3 + len - 4, o + TS)
      const progInfoLen = ((buf[p + 10] & 0x0f) << 8) | buf[p + 11]
      const streams: PmtStream[] = []
      for (let q = p + 12 + progInfoLen; q + 5 <= end;) {
        const type = buf[q]
        const epid = ((buf[q + 1] & 0x1f) << 8) | buf[q + 2]
        const esLen = ((buf[q + 3] & 0x0f) << 8) | buf[q + 4]
        let codec = CODEC_BY_TYPE[type] ?? `0x${type.toString(16)}`
        let lang: string | undefined
        for (let d = q + 5; d + 5 <= Math.min(q + 5 + esLen, end); d += 2 + buf[d + 1]) {
          if (buf[d] === 0x0a && buf[d + 1] >= 3) {
            lang = String.fromCharCode(buf[d + 2], buf[d + 3], buf[d + 4]).toLowerCase()
            break
          }
        }
        if (type === 0x06) {
          for (let d = q + 5; d + 2 <= q + 5 + esLen && d + 2 <= end;) {
            const tag = buf[d]; const dl = buf[d + 1]
            if (tag === 0x6a) codec = 'ac3'
            else if (tag === 0x7a) codec = 'eac3'
            else if (tag === 0x7b) codec = 'dts'
            else if (tag === 0x59) codec = codec === 'private' ? 'dvb_subtitle' : codec
            else if (tag === 0x56) codec = codec === 'private' ? 'teletext' : codec
            else if (tag === 0x05 && dl >= 4) {
              const id = String.fromCharCode(buf[d + 2], buf[d + 3], buf[d + 4], buf[d + 5])
              if (id === 'AC-3') {
                codec = 'ac3'
              } else if (id === 'EAC3') {
                codec = 'eac3'
              } else if (id === 'Opus') {
                codec = 'opus'
              } else if (id === 'DTS1' || id === 'DTS2' || id === 'DTS3') {
                codec = 'dts'
              }
            }
            d += 2 + dl
          }
        }
        streams.push({ pid: epid, type, codec, ...(lang && { lang }) })
        q += 5 + esLen
      }
      return streams
    }
  }
  return null
}

export const isVideoCodec = (c: string) => VIDEO.has(c)
export const isAudioCodec = (c: string) => AUDIO.has(c)
/** Audio that Chrome, Firefox and Electron can't play from MPEG-TS (MP2 is common on DVB channels) */
export const needsAudioFix = (c: string) =>
  c === 'ac3' || c === 'eac3' || c === 'dts' || c === 'pcm_bluray' || c === 'mp2'

/** The kinds of sound the web player looks for in the table (AAC, MP2, Dolby Digital): it takes the first of them */
const TAKEN = new Set([0x0f, 0x11, 0x03, 0x04, 0x81])

/**
 * Does the sound have to be converted for a browser? That there is AAC somewhere isn't enough: the player takes the
 * first track it knows, and with Dolby before the AAC that was one no browser plays. Tracks it doesn't know (Dolby
 * Digital Plus, DTS) it passes over, which is fine, unless what it takes instead is in another language: converting
 * makes the first track of all of them.
 */
export function soundNeedsFix (streams: PmtStream[]): boolean {
  const audio = streams.filter((s) => isAudioCodec(s.codec))
  const taken = audio.find((s) => TAKEN.has(s.type) || s.codec === 'opus')
  if (!taken) return audio.some((s) => needsAudioFix(s.codec))
  if (needsAudioFix(taken.codec)) return true
  const [first] = audio
  return needsAudioFix(first.codec) && !!first.lang && !!taken.lang && first.lang !== taken.lang
}

/**
 * The presentation time (ms) of the first keyframe that begins in these packets: the frame a copy made from here
 * on starts with, as ffmpeg leaves out the pictures before the first whole one. Undefined: none begins here, or
 * it says no time.
 */
export function firstVideoPts (buf: Uint8Array): number | undefined {
  let i = findSync(buf)
  if (i < 0) return undefined
  for (; i + TS <= buf.length; i += TS) {
    if (buf[i] !== SYNC) {
      const next = findSync(buf.subarray(i))
      if (next < 0) return undefined
      i += next - TS
      continue
    }
    // (only a packet that begins something, has something in it, and is marked as a place to start)
    const field = (buf[i + 3] >> 4) & 3
    if (!(buf[i + 1] & 0x40) || field !== 3 || buf[i + 4] === 0 || !(buf[i + 5] & 0x40)) continue
    const p = i + 5 + buf[i + 4]
    if (p + 14 > i + TS) continue
    const video = buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1 && (buf[p + 3] & 0xf0) === 0xe0
    if (!video || !(buf[p + 7] & 0x80)) continue
    // 33 bits, so sums and not shifts
    const pts = (buf[p + 9] & 0x0e) * 536870912 + buf[p + 10] * 4194304 + (buf[p + 11] & 0xfe) * 16384
      + buf[p + 12] * 128 + (buf[p + 13] >> 1)
    return pts / 90
  }
  return undefined
}

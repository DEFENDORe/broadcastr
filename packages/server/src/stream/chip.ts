// The graphics chip reading a video: what ffmpeg is told so that decoding and resizing happen there too, and
// which formats the chip in this computer gets right. Each is tried out before it is relied on.

import type { MediaProbe } from '@broadcastr/core/types'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import { ff } from './ffmpeg'
import { HW_ENCODER, hwPossible, tryFfmpeg, type HwKind } from './hardware'
import { normVideo } from './vodInfo'

/** What is known of the video to convert: the codec at least */
export type Video = NonNullable<MediaProbe['video']>
/** Pictures of 8 bits, or of 10 (HDR) */
type Depth = 'nv12' | 'p010le'

/** For each way of encoding: what decodes beside it, what it calls pictures that are on the chip, and what resizes */
const CHIP: Record<HwKind, { decode: string, pictures: string, resize: string }> = {
  videotoolbox: { decode: 'videotoolbox', pictures: 'videotoolbox_vld', resize: 'scale_vt' },
  nvenc: { decode: 'cuda', pictures: 'cuda', resize: 'scale_cuda' },
  qsv: { decode: 'qsv', pictures: 'qsv', resize: 'vpp_qsv' },
  vaapi: { decode: 'vaapi', pictures: 'vaapi', resize: 'scale_vaapi' },
  amf: { decode: 'd3d11va', pictures: 'd3d11', resize: 'vpp_amf' },
}

/**
 * Before the input: decode on the chip, and leave the pictures there. A format it can't read then
 * ends in an error at once (rather than quietly going to the processor), and is converted another way.
 */
export const readOnChip = (kind: HwKind, vaapiDevice: string) => [
  ...(kind === 'vaapi' ? ['-vaapi_device', vaapiDevice || '/dev/dri/renderD128'] : []),
  '-hwaccel', CHIP[kind].decode, '-hwaccel_output_format', CHIP[kind].pictures,
]

/** Resizes on the chip to at most `height`. The width is worked out here: Intel's filter knows no "-2". */
export const resizeOnChip = (kind: HwKind, height: number | undefined, depth: Depth) => CHIP[kind].resize + '='
  + (height ? `w='2*round(iw*min(${height},ih)/ih/2)':h='min(${height},ih)':` : '')
  + `format=${depth}`

/** From the chip to the processor, for what only that can do */
export const offChip = (depth: Depth) => `hwdownload,format=${depth}`

/**
 * Resized on the chip, and on to the encoder there. On a Mac by way of memory: Apple's encoder takes its
 * time over pictures it is handed on the chip (4K film to 1080p: 1.7 times as fast as it plays; this way 3.7).
 */
export const chipToEncoder = (kind: HwKind, height: number | undefined) =>
  resizeOnChip(kind, height, 'nv12') + (kind === 'videotoolbox' ? ',' + offChip('nv12') : '')

/**
 * What is tried out, with a moment of video made for it. HEVC and AV1 in 10 bits, as films are. H.264
 * in 10 bits is rare, and few chips know it.
 */
const FORMATS: Record<string, { encoder: string, made: string, depth: Depth }> = {
  h264: { encoder: 'libx264', made: 'yuv420p', depth: 'nv12' },
  hevc: { encoder: 'libx265', made: 'yuv420p10le', depth: 'p010le' },
  av1: { encoder: 'libsvtav1', made: 'yuv420p10le', depth: 'p010le' },
}
/** Half blue, half orange, and how bright and colourful each half is (Y, U, V) */
const PICTURE = 'color=0x2060c0:s=640x720:r=25,pad=1280:720:0:0:0xe08020'
const HALVES = [[91, 180, 93], [141, 72, 177]]

/** Did the picture come back from the chip as it went in? One of 320x180, in the middle of each half */
function looksRight (b: Buffer, depth: Depth) {
  const [w, h] = [320, 180]
  const size = depth === 'nv12' ? 1 : 2
  if (b.length < w * h * 1.5 * size) return false
  // (of 10 bits, the upper byte is what the 8 bits would have been)
  const at = (i: number) => b[i * size + size - 1]
  return HALVES.every((want, half) => {
    const x = w / 4 + half * w / 2
    const colour = w * h + (h / 4) * w + x
    const got = [at((h / 2) * w + x), at(colour), at(colour + 1)]
    return got.every((v, i) => Math.abs(v - want[i]) <= 8)
  })
}

interface Tried { reads: Set<string>, done: boolean, ready: Promise<void> }
let tried: Tried & { key: string } | null = null

/**
 * Which formats the chosen chip reads here. Empty until that has been tried out, which the first call
 * for a chip starts: a second or two, and meanwhile the processor decodes, as it always can.
 * `again`: tried out once more (a driver that has been installed since, say).
 */
export function chipReads (s: Pick<ServerSettings, 'hwaccel' | 'vaapiDevice'>, again = false): Tried {
  const kind = s.hwaccel
  const f = ff()
  if (kind === 'none' || !hwPossible(kind) || !f.encoders.has(HW_ENCODER[kind]) || !f.filters.has(CHIP[kind].resize)) {
    return { reads: new Set(), done: true, ready: Promise.resolve() }
  }
  const key = [f.ffmpeg, f.version, kind, s.vaapiDevice].join('|')
  if (tried?.key === key && !again) return tried
  const run: Tried & { key: string } = { key, reads: new Set(), done: false, ready: Promise.resolve() }
  tried = run
  run.ready = (async () => {
    for (const [codec, { encoder, made, depth }] of Object.entries(FORMATS)) {
      if (!f.encoders.has(encoder)) continue
      const sample = await tryFfmpeg([
        '-f', 'lavfi', '-i', PICTURE, '-frames:v', '20', '-pix_fmt', made, '-c:v', encoder, '-f', 'matroska', 'pipe:1',
      ])
      if (tried !== run) return
      if (!sample.ok) continue
      // Both ways it is used: encoded on the chip, and handed to the processor
      const r = await tryFfmpeg([
        ...readOnChip(kind, s.vaapiDevice), '-i', 'pipe:0',
        '-map', '0:v:0', '-vf', `${resizeOnChip(kind, 180, depth)},${offChip(depth)}`,
        '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
        '-map', '0:v:0', '-vf', chipToEncoder(kind, 360),
        '-c:v', HW_ENCODER[kind], '-b:v', '2M', '-f', 'null', '-',
      ], sample.out)
      if (tried !== run) return
      if (r.ok && looksRight(r.out, depth)) run.reads.add(codec)
    }
    run.done = true
  })()
  return run
}

/**
 * Can the chosen chip decode this video? When its pixel format is known, that has to be an ordinary one
 * too. And one filmed sideways would stay sideways: ffmpeg only turns pictures the processor decoded.
 * Nor does it get one made of fields (interlaced): those are joined by the processor (deinterlaceFilter),
 * and chips were only ever tried out with whole pictures.
 */
export function chipCanRead (s: ServerSettings, v: Video | undefined): boolean {
  if (v?.turned || v?.interlaced) return false
  const codec = normVideo(v?.codec)
  if (!codec || !chipReads(s).reads.has(codec)) return false
  return !v?.pixFmt || v.pixFmt === 'yuv420p' || (v.pixFmt === 'yuv420p10le' && codec !== 'h264')
}

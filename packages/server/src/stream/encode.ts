// What ffmpeg is told when it converts: quality profiles, HDR made SDR, AAC sound, and the video: who decodes,
// resizes and encodes it, and who does when that fails.

import type { MediaProbe } from '@broadcastr/core/types'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import { ff } from './ffmpeg'
import { chipCanRead, chipToEncoder, offChip, readOnChip, resizeOnChip, type Video } from './chip'
import { HW_ENCODER, hwPossible } from './hardware'
import { isDolby5 } from './vodInfo'

export const PROFILES: Record<string, { height: number, vbit: string, maxrate: string, abit: string }> = {
  '1080p': { height: 1080, vbit: '6M', maxrate: '8M', abit: '192k' },
  '720p': { height: 720, vbit: '3M', maxrate: '4M', abit: '160k' },
  '480p': { height: 480, vbit: '1400k', maxrate: '1800k', abit: '128k' },
  '360p': { height: 360, vbit: '800k', maxrate: '1M', abit: '96k' },
}

/** Which kind of HDR a picture is, if it is HDR at all */
export type HdrKind = 'pq' | 'hlg'
export const hdrOf = (v?: MediaProbe['video']): HdrKind | undefined => (v?.hdr ? (v.hlg ? 'hlg' : 'pq') : undefined)

/**
 * The filters that turn an HDR picture into SDR (BT.709), or '' when this ffmpeg can't.
 *
 * An HDR picture converted to H.264 as it is keeps its HDR values, which a player expecting SDR
 * shows grey and washed out. So the light is worked out (linear), squeezed into SDR's range and
 * written out again as ordinary BT.709. The curve is Möbius: what SDR can show stays nearly as it
 * was and only the highlights are rolled off. (Hable's, the other common choice, darkens the
 * whole picture: a scene lit like SDR came out at about two thirds of its brightness.)
 *
 * The colour description is stated first (setparams) rather than read from the picture: a file
 * often says only that it is HDR, and zscale stops on a frame whose colours it doesn't know.
 * HDR is BT.2020 in practice, so only the transfer differs (PQ for HDR10 and Dolby Vision, HLG
 * for broadcasts). Dolby Vision profile 8 has an HDR10 picture underneath, which is what this uses.
 */
export function toneMapFilter (hdr: HdrKind | undefined): string {
  if (!hdr) return ''
  const f = ff().filters
  if (!f.has('setparams')) return ''
  // What the file says of its colours is often missing or wrong: say it, so the sums start right
  const from =
    `setparams=color_trc=${hdr === 'hlg' ? 'arib-std-b67' : 'smpte2084'}:color_primaries=bt2020:colorspace=bt2020nc`
  // (Jellyfin's tonemapx is three times as fast, but the same film came out about a fifth darker and
  // a quarter less colourful with it, whatever its settings. This chain keeps up at 1080p anyway.)
  if (!f.has('zscale') || !f.has('tonemap')) return ''
  return [
    from,
    // 100 nits is SDR's white: everything brighter is what the curve has to fold in
    'zscale=t=linear:npl=100',
    'format=gbrpf32le',
    'zscale=p=bt709',
    // desat=0: bright colours keep their colour rather than fading towards white
    'tonemap=mobius:desat=0',
    'zscale=t=bt709:m=bt709:r=tv',
    'format=yuv420p',
  ].join(',')
}

/** The colour description written into an SDR picture made from HDR, for players that read it */
const SDR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']

/**
 * Makes whole pictures of one that comes as two fields (interlaced), as much of television does: converted
 * as it is, everything that moves has a comb's teeth along its edges. Only pictures that say they are made
 * of fields are touched, as a channel may send both kinds, and as many come out as went in. '' when the
 * video is known to have whole pictures, or this ffmpeg can't.
 */
function deinterlaceFilter (video: Video | undefined): string {
  if (video?.interlaced === false) return ''
  // (bwdif gives the better picture of the two, and was the quicker one when measured)
  const how = ['bwdif', 'yadif'].find((f) => ff().filters.has(f))
  return how ? `${how}=mode=send_frame:deint=interlaced` : ''
}

/**
 * Who converts the video. `chip`: the graphics chip decodes, resizes and encodes it. `encoder`: the
 * chip only encodes what the processor decoded. `processor`: the chip isn't used.
 */
const WAYS = ['chip', 'encoder', 'processor'] as const
export interface VideoArgs {
  way: typeof WAYS[number]
  pre: string[]
  args: string[]
  /** The picture to put out, where it is one that was made of two (subtitles drawn into it): not the file's own */
  map?: string
}

/** Videos a way of converting failed for, and from which way on to try for the next ten minutes */
const failed = new Map<string, { from: number, until: number }>()
/** The chip they failed with: another one starts with a clean sheet */
let failedWith = 'none'

/** ffmpeg gave no picture for `id` this way. True: there is another way, which is taken from now on. */
export function convertOtherwise (id: string, { way }: VideoArgs): boolean {
  const from = WAYS.indexOf(way) + 1
  if (from >= WAYS.length) return false
  if (failed.size > 500) failed.clear()
  // (two at once may fail, one further on than the other)
  failed.set(id, { from: Math.max(from, waysFailed(id)), until: Date.now() + 10 * 60_000 })
  return true
}
/** For the log, when there is another way */
export const chipFailed = ({ way }: VideoArgs) => way === 'chip'
  ? "the graphics chip couldn't decode it, so the processor does that"
  : 'the hardware encoder failed, converting with the processor'
function waysFailed (id: string | undefined): number {
  const f = id === undefined ? undefined : failed.get(id)
  return f && f.until > Date.now() ? f.from : 0
}

/**
 * Video arguments for H.264 at a profile, on the graphics chip as far as one is set up and can.
 * `hdr`: the picture is HDR, so it is made SDR on the way (when this ffmpeg can).
 * `video`: what is converted, if known: the chip only decodes formats it has been seen to get right, and
 * what is not known to have whole pictures is deinterlaced (by the processor, before anything else).
 * `id`: what to remember this video by when a way of converting it fails (convertOtherwise).
 */
export function videoEncodeArgs (s: ServerSettings, profile: string | undefined, opts: {
  live?: boolean
  hdr?: HdrKind
  video?: Video
  id?: string
  /**
   * Subtitles that are pictures (Blu-ray, DVD, broadcast), drawn into the picture: the file's track of that number.
   * The processor decodes then, as the two are put together there.
   */
  burn?: number
} = {}): VideoArgs {
  // Dolby Vision with no ordinary picture underneath: only this filter knows how its colours are written. (It has to
  // be told what they come out as, like the others: such a film mostly says nothing of it.)
  const five = isDolby5(opts.video) && ff().filters.has('tonemapx')
  const tm = five
    ? 'setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc,'
      + 'tonemapx=tonemap=mobius:desat=0:t=bt709:m=bt709:p=bt709:r=tv:format=yuv420p'
    : toneMapFilter(opts.hdr)
  // Making a picture SDR works on each pixel with floating point: affordable at 1080p, too slow at
  // 4K to keep up, so an HDR film converted at "original" size comes out at 1080p at most
  const prof = profile ? PROFILES[profile] : tm ? PROFILES['1080p'] : undefined
  const rate = prof
    ? ['-b:v', prof.vbit, '-maxrate', prof.maxrate, '-bufsize', prof.maxrate]
    : ['-b:v', '8M', '-maxrate', '12M', '-bufsize', '12M']
  const gop = opts.live ? ['-g', '50', '-keyint_min', '25'] : ['-g', '96']
  const tags = tm ? SDR_TAGS : []
  const { burn } = opts
  // Scaled first: the SDR conversion then has fewer pixels to work on
  const scale = prof ? `scale=-2:'min(${prof.height},ih)'` : ''
  const whole = deinterlaceFilter(opts.video)
  const filters = (...f: string[]) => {
    const chain = f.filter(Boolean)
    if (burn === undefined) { const vf = chain.join(','); return vf ? ['-vf', vf] : [] }
    // Whole pictures first, then the subtitles over them at the picture's own size (they are drawn for a screen
    // of theirs, often another height than a film that was cut to its picture), then everything else
    const first = whole && chain[0] === whole ? chain.shift()! : 'null'
    const { width, height } = opts.video ?? {}
    const sized = width && height ? `[0:${burn}]scale=${width}:${height}[s];` : ''
    const rest = chain.length ? ',' + chain.join(',') : ''
    return [
      '-filter_complex',
      `${sized}[0:v:0]${first}[p];[p]${sized ? '[s]' : `[0:${burn}]`}overlay=eof_action=pass${rest}[v]`,
    ]
  }
  const map = burn === undefined ? {} : { map: '[v]' }

  // The chosen hardware encoder, if this ffmpeg has it and it can exist on this computer (else the CPU)
  const hw = s.hwaccel
  if (hw !== failedWith) { failed.clear(); failedWith = hw }
  const skip = waysFailed(opts.id)
  if (hw !== 'none' && skip < 2 && ff().encoders.has(HW_ENCODER[hw]) && hwPossible(hw)) {
    const enc = [
      '-c:v', HW_ENCODER[hw], ...(hw === 'nvenc' ? ['-preset', 'p4'] : []), ...rate, ...gop, '-bf', '0', ...tags,
    ]
    // VAAPI only takes pictures that are on the chip already
    const onChip = hw === 'vaapi' ? ['format=nv12', 'hwupload'] : []
    if (skip < 1 && burn === undefined && !five && chipCanRead(s, opts.video)) {
      // Making it SDR stays with the processor, so that it looks the same on every computer
      const vf = tm
        ? filters(resizeOnChip(hw, prof?.height, 'p010le'), offChip('p010le'), tm, ...onChip)
        : filters(chipToEncoder(hw, prof?.height))
      return { way: 'chip', pre: readOnChip(hw, s.vaapiDevice), args: [...vf, ...enc] }
    }
    return {
      ...map,
      way: 'encoder',
      pre: hw === 'vaapi' ? ['-vaapi_device', s.vaapiDevice || '/dev/dri/renderD128'] : [],
      args: [
        ...filters(whole, scale, tm, ...onChip),
        ...enc,
        ...(hw === 'nvenc' || hw === 'videotoolbox' ? ['-pix_fmt', 'yuv420p'] : []),
      ],
    }
  }
  // (the SDR conversion already ends in yuv420p)
  const pix = tm ? filters(whole, scale, tm)
    : scale || whole || burn !== undefined ? filters(whole, scale, 'format=yuv420p') : ['-pix_fmt', 'yuv420p']
  return {
    ...map,
    way: 'processor',
    pre: [],
    args: [
      ...pix, '-c:v', 'libx264', '-preset', 'veryfast', ...(opts.live ? ['-tune', 'zerolatency'] : []),
      '-profile:v', 'high', ...rate, ...gop, '-sc_threshold', '0',
      // No B-frames: they make the encoder hold the picture back a few frames, which a growing MP4
      // can't describe to the browser, so the sound would run that much ahead
      '-bf', '0', ...tags,
    ],
  }
}

/**
 * A channel going into ffmpeg. It is looked at for half a second before anything comes out: by itself
 * ffmpeg takes five, which a channel that arrives no faster than it plays keeps everybody waiting for.
 * What is inside is listed at the start, so sound that only begins later is found all the same.
 */
export const CHANNEL_IN = [
  '-fflags', '+genpts+discardcorrupt', '-analyzeduration', '500000', '-f', 'mpegts', '-i', 'pipe:0',
]

export const audioAacArgs = (bitrate = '192k') => ['-c:a', 'aac', '-ac', '2', '-b:a', bitrate, '-ar', '48000']

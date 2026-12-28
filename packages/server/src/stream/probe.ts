// Asking ffprobe what is in a file or stream: its tracks, its chapters, where its keyframes are.

import { spawn } from 'node:child_process'
import type { MediaProbe } from '@broadcastr/core/types'
import type { FileChapter } from '@broadcastr/core/lib/skips'
import { askingAs, ff, redact } from './ffmpeg'
import type { Dolby } from './vodInfo'

interface AskOptions {
  userAgent?: string
  timeout?: number
  /** The answer is no longer wanted */
  signal?: AbortSignal
}

/** ffprobe a file or URL. */
export async function probe (input: string, opts: AskOptions = {}): Promise<MediaProbe> {
  const f = ff()
  if (!f.probeOk) throw new Error('ffprobe was not found')
  return parseProbe(await ask(
    input,
    ['-show_format', '-show_streams', '-analyzeduration', '5000000', '-probesize', '10000000'],
    opts
  ))
}

/** The chapters written in a file, with their names */
export async function fileChapters (input: string): Promise<FileChapter[]> {
  if (!ff().probeOk) return []
  return (await ask(input, ['-show_chapters'], { timeout: 15_000 }) as { chapters?: FileChapter[] }).chapters ?? []
}

/** Runs ffprobe and reads its answer */
async function ask (input: string, what: string[], opts: AskOptions): Promise<any> {
  const f = ff()
  const args = ['-v', 'error', '-print_format', 'json', ...what]
  if (/^https?:/i.test(input)) {
    args.push('-user_agent', opts.userAgent || 'VLC/3.0.20 LibVLC/3.0.20', '-rw_timeout', '15000000')
  }
  args.push(input)
  opts.signal?.throwIfAborted()
  const out = await new Promise<string>((resolve, reject) => {
    const p = spawn(f.ffprobe, askingAs(args), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    opts.signal?.addEventListener('abort', () => p.kill('SIGKILL'), { once: true })
    let so = '', se = ''
    const t = setTimeout(() => {
      p.kill('SIGKILL')
      reject(new Error('Probing the file took too long.'))
    }, opts.timeout ?? 30_000)
    p.stdout.on('data', (d) => { so += d })
    p.stderr.on('data', (d) => { se += d })
    p.on('error', (e) => { clearTimeout(t); reject(new Error('ffprobe could not run: ' + e.message)) })
    // ('exit' may come before the last of what it said)
    p.on('close', (code) => {
      clearTimeout(t)
      code === 0 ? resolve(so) : reject(new Error(redact(se.trim().split('\n').pop() || `ffprobe exited ${code}`)))
    })
  })
  return JSON.parse(out)
}

/**
 * Where a copied (not re-encoded) picture can start for a seek to `t` seconds: the keyframe at or
 * before it, in seconds from the start of the file. Copied video can only begin on a keyframe, so the
 * sound has to begin there too or it plays early by the difference. `lead` is how far past the
 * keyframe ffmpeg must be asked to seek to land on it (it aims a little early when a file has B-frames).
 * Undefined when the file can't be seeked to a keyframe reliably (MPEG-TS and the like).
 */
export async function keyframeAt (input: string, t: number, opts: {
  userAgent?: string
  timeout?: number
} = {}): Promise<{ at: number, lead: number } | undefined> {
  const f = ff()
  if (!f.probeOk) return undefined
  const args = [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'format=start_time:stream=has_b_frames:packet=pts_time,flags', '-of', 'csv',
  ]
  if (/^https?:/i.test(input)) {
    args.push('-user_agent', opts.userAgent || 'VLC/3.0.20 LibVLC/3.0.20', '-rw_timeout', '8000000')
  }
  // "+t" counts from the start of the file, like ffmpeg's -ss; a few packets are enough (the first is the one)
  args.push('-read_intervals', `+${(t + 0.002).toFixed(3)}%+#6`, input)
  const out = await new Promise<string>((resolve) => {
    const p = spawn(f.ffprobe, askingAs(args), { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let so = ''
    const timer = setTimeout(() => { p.kill('SIGKILL'); resolve('') }, opts.timeout ?? 5000)
    p.stdout.on('data', (d) => { so += d })
    p.on('error', () => { clearTimeout(timer); resolve('') })
    p.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? so : '') })
  })
  let start = 0, bframes = false
  let first: { pts: number, key: boolean } | undefined
  for (const line of out.split('\n')) {
    const c = line.trim().split(',')
    if (c[0] === 'format') start = Number(c[1]) || 0
    else if (c[0] === 'stream') bframes = Number(c[1]) > 0
    else if (c[0] === 'packet' && !first && c[1] && c[1] !== 'N/A') {
      first = { pts: Number(c[1]), key: (c[2] ?? '').includes('K') }
    }
  }
  if (!first || !first.key || Number.isNaN(first.pts)) return undefined
  const at = Math.max(0, first.pts - start)
  // Landed after the place asked for: this file doesn't seek to keyframes (no index)
  if (at > t + 0.05) return undefined
  // (a file that starts a few thousandths in starts at the start)
  return { at: at < 0.011 ? 0 : Math.round(at * 1000) / 1000, lead: bframes ? 0.131 : 0.002 }
}

/**
 * Where in a file (bytes) the last picture to start on before `t` seconds is, and when that one is due. Undefined:
 * the file doesn't say, or not soon.
 */
export async function placeOf (file: string, t: number): Promise<{ at: number, pos: number } | undefined> {
  if (!ff().probeOk) return undefined
  const said = await ask(
    file,
    ['-select_streams', 'v:0', '-show_entries', 'packet=pos,pts_time', '-read_intervals', `+${t.toFixed(3)}%+#1`],
    { timeout: 5000 }
  ).catch(() => undefined) as { packets?: { pos?: string, pts_time?: string }[] } | undefined
  const [p] = said?.packets ?? []
  const at = Number(p?.pts_time)
  const pos = Number(p?.pos)
  return p?.pts_time && Number.isFinite(at) && pos > 0 ? { at, pos } : undefined
}

const TEXT_SUBS = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'])

function parseProbe (j: any): MediaProbe {
  const streams: any[] = j.streams ?? []
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const fps = (r?: string) => {
    if (!r) return undefined
    const [a, b] = r.split('/').map(Number)
    return a && b ? Math.round((a / b) * 100) / 100 : undefined
  }
  const p: MediaProbe = {
    container: j.format?.format_name,
    duration: Number(j.format?.duration) || undefined,
    bitrate: Number(j.format?.bit_rate) || undefined,
  }
  if (v) {
    // Dolby Vision of the kind with no ordinary picture underneath (profile 5): its colours are written in a way of
    // their own, and read like any other's they come out green and purple. Said of HEVC only, and of all of it:
    // missing, it was looked at by a version that didn't ask.
    const dolby: Dolby = v.codec_name !== 'hevc' ? {} : {
      dolby5: !!v.side_data_list?.some((d: any) => /^DOVI/.test(d.side_data_type) && Number(d.dv_profile) === 5),
    }
    p.video = {
      codec: v.codec_name ?? '',
      width: v.width,
      height: v.height,
      fps: fps(v.avg_frame_rate) || fps(v.r_frame_rate),
      profile: v.profile,
      pixFmt: v.pix_fmt,
      hdr: /smpte2084|arib-std-b67/.test(v.color_transfer || '') || undefined,
      hlg: v.color_transfer === 'arib-std-b67' || undefined,
      turned: !!v.side_data_list?.some((d: any) => d.side_data_type === 'Display Matrix'),
      interlaced: v.field_order === 'progressive' ? false : /^(tt|bb|tb|bt)$/.test(v.field_order) || undefined,
      ...dolby,
    }
  }
  p.audio = streams.filter((s) => s.codec_type === 'audio').map((s) => ({
    codec: s.codec_name ?? '',
    channels: s.channels,
    rate: Number(s.sample_rate) || undefined,
    lang: s.tags?.language,
    title: s.tags?.title,
    index: s.index,
  }))
  p.subs = streams.filter((s) => s.codec_type === 'subtitle').map((s) => ({
    codec: s.codec_name ?? '',
    lang: s.tags?.language,
    title: s.tags?.title,
    index: s.index,
    forced: !!s.disposition?.forced,
    text: TEXT_SUBS.has(s.codec_name),
  }))
  return p
}

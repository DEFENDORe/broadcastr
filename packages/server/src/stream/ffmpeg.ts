// ffmpeg and ffprobe: finding them, what they can do, starting and stopping them, and what the running jobs say.
// What they are told is in encode.ts, what they find out about a file in probe.ts.

import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { headersIn } from '@broadcastr/core/lib/streamHeaders'
import { realAddresses } from './oneConnection'

export interface FfmpegInfo {
  ffmpeg: string
  ffprobe: string
  version: string | null
  encoders: Set<string>
  /** Video filters (`zscale` and `tonemap` turn an HDR picture into SDR; not every build has them) */
  filters: Set<string>
  /** Bitstream filters (`dovi_rpu` takes Dolby Vision out of a copied picture; ffmpeg 7 and later) */
  bsfs: Set<string>
  ok: boolean
  probeOk: boolean
  /** Every place that was tried, and why it didn't work (shown in the server settings) */
  tried: { path: string, error: string }[]
}

let info: FfmpegInfo | null = null

const IS_WIN = process.platform === 'win32'
const EXE = IS_WIN ? '.exe' : ''

/** Where ffmpeg usually lives when it isn't on the PATH of an app started from the Dock / Start menu. */
function commonDirs (): string[] {
  const home = homedir()
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [
      join(local, 'Microsoft', 'WinGet', 'Links'),
      'C:\\ffmpeg\\bin',
      join(process.env.ProgramFiles || 'C:\\Program Files', 'ffmpeg', 'bin'),
      'C:\\ProgramData\\chocolatey\\bin',
      join(home, 'scoop', 'shims'),
    ]
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/opt/local/bin',
    '/usr/bin',
    '/snap/bin',
    '/bin',
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    '/nix/var/nix/profiles/default/bin',
    join(home, '.nix-profile', 'bin'),
  ]
}

function tryRun (bin: string): { version: string | null, error?: string } {
  try {
    const r = spawnSync(bin, ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
    if (r.error) {
      return {
        version: null,
        error: (r.error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not found' : r.error.message,
      }
    }
    if (r.signal) {
      return {
        version: null,
        error: `was stopped by the system (${r.signal}); on a Mac this usually means it is blocked by Gatekeeper`,
      }
    }
    const v = /(?:ffmpeg|ffprobe) version (\S+)/.exec(r.stdout || '')?.[1] ?? null
    return v
      ? { version: v }
      : { version: null, error: (r.stderr || r.stdout || `exited ${r.status}`).trim().split('\n').pop() }
  } catch (e) { return { version: null, error: (e as Error).message } }
}

/**
 * Finds a working ffmpeg: the path set in the server settings → the command line / env → the copy
 * broadcastr ships (Jellyfin's build, see scripts/ffmpeg.mjs) → PATH → the usual install folders.
 * Ours comes before whatever happens to be installed, so every install plays files the same way and
 * has what that needs (fast tone mapping, the Dolby Vision tools); one chosen on purpose still wins.
 */
export function initFfmpeg (opts: {
  ffmpeg?: string
  ffprobe?: string
  bundled?: string
  configured?: string
}): FfmpegInfo {
  const tried: FfmpegInfo['tried'] = []
  const candidates: string[] = []
  const add = (p?: string) => { if (p && !candidates.includes(p)) candidates.push(p) }
  add(opts.configured?.trim())
  add(opts.ffmpeg)
  add(process.env.BROADCASTR_FFMPEG)
  add(opts.bundled)
  add('ffmpeg' + EXE)
  for (const d of commonDirs()) { const p = join(d, 'ffmpeg' + EXE); if (existsSync(p)) add(p) }

  let ffmpeg = candidates[0] ?? 'ffmpeg'
  let version: string | null = null
  for (const c of candidates) {
    const r = tryRun(c)
    if (r.version) {
      ffmpeg = c
      version = r.version
      break
    }
    tried.push({ path: c, error: r.error || 'did not run' })
  }

  // ffprobe: explicitly given, else next to the ffmpeg that works, else anywhere ffmpeg could be
  const probes: string[] = []
  const addP = (p?: string) => { if (p && !probes.includes(p)) probes.push(p) }
  addP(opts.ffprobe)
  addP(process.env.BROADCASTR_FFPROBE)
  if (version && (ffmpeg.includes('/') || ffmpeg.includes('\\'))) addP(join(dirname(ffmpeg), 'ffprobe' + EXE))
  addP('ffprobe' + EXE)
  for (const d of commonDirs()) { const p = join(d, 'ffprobe' + EXE); if (existsSync(p)) addP(p) }
  let ffprobe = probes[0] ?? 'ffprobe'
  let probeOk = false
  for (const c of probes) {
    const r = tryRun(c)
    if (r.version) {
      ffprobe = c
      probeOk = true
      break
    }
    tried.push({ path: c, error: r.error || 'did not run' })
  }

  const encoders = new Set<string>()
  if (version) {
    const e = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
    for (const line of (e.stdout || '').split('\n')) {
      const m = /^\s*V\S*\s+(\S+)/.exec(line)
      if (m) encoders.add(m[1])
    }
  }
  const filters = new Set<string>()
  if (version) {
    const r = spawnSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
    // Lines look like " .S zscale  V->V  Apply resizing…": flags, name, inputs->outputs
    for (const line of (r.stdout || '').split('\n')) {
      const m = /^\s*[.A-Z|]{2,3}\s+(\S+)\s+\S*->\S*/.exec(line)
      if (m) filters.add(m[1])
    }
  }
  const bsfs = new Set<string>()
  if (version) {
    const b = spawnSync(ffmpeg, ['-hide_banner', '-bsfs'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
    for (const line of (b.stdout || '').split('\n')) if (/^[a-z0-9_]+$/.test(line.trim())) bsfs.add(line.trim())
  }
  info = { ffmpeg, ffprobe, version, encoders, filters, bsfs, ok: !!version, probeOk, tried }
  return info
}

export const ff = () => info ?? initFfmpeg({})

export type FfProc = ChildProcessByStdio<Writable | null, Readable, Readable>

export type FfKind = 'transcode' | 'remux' | 'audio' | 'record'

/** Live numbers ffmpeg reports about a job (from -progress) */
export interface FfStats {
  fps?: number
  speed?: number
  bitrate?: string
  outTime?: number
  frames?: number
  size?: number
  dropped?: number
  dup?: number
}

export interface FfJob {
  id: number
  label: string
  kind: FfKind
  started: number
  /** What it reads (credentials hidden) */
  input: string
  /** Plain-language summary of what it does to the picture and sound */
  video: string
  audio: string
  output: string
  /** The full command, credentials hidden */
  command: string
  stats: FfStats
  /** The process id (Activity → Server counts its processor time) */
  pid?: number
  ended?: number
  exitCode?: number | null
  error?: string
  /** Lines of ffmpeg's own output (warnings and errors) kept for Activity → "ffmpeg output" */
  logLines?: number
}

/** ffmpeg's own output per job (warnings and errors, credentials hidden), fetched on demand so
 *  the Activity poll stays small. Kept for running jobs and the recent finished ones. */
const outputs = new Map<number, string[]>()
const MAX_OUT = 400
export const jobOutput = (id: number) => outputs.get(id)

/** Running ffmpeg processes (Activity + transcode limit) */
export const running = new Map<number, FfJob>()
/** Their processes */
const procs = new Set<FfProc>()
/** Those told to stop, which take a moment */
const ending = new Set<number>()
/** The last finished jobs, newest first (Activity → "Recent ffmpeg jobs", for debugging) */
export const finished: FfJob[] = []
/** Where ffmpeg's own messages go (set by the server: its log) */
let ffLog: (level: 'info' | 'warn' | 'error', msg: string) => void = (l, m) => console.warn(`[${l}] ${m}`)
export const setFfLog = (fn: typeof ffLog) => { ffLog = fn }

let jobSeq = 0

/** Hides logins in stream addresses: keeps the host and the file name only */
export function redact (s: string) {
  return realAddresses(s).replace(/(https?:\/\/)([^/\s'"]+)(\/[^\s'"]*)?/gi, (_m, proto: string, host: string, path = '') => {
    const h = host.replace(/^[^@]*@/, '')
    const last = path.split('?')[0].split('/').filter(Boolean).pop() ?? ''
    return `${proto}${h}${path ? '/…/' + last : ''}`
  })
}

/** Reads the arguments and says what the job does, in words */
function describe (args: string[]) {
  const val = (flag: string) => { const i = args.lastIndexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  const inputs = args.map((a, i) => (args[i - 1] === '-i' ? a : null)).filter(Boolean) as string[]
  const input = inputs.map((i) =>
    (i === 'pipe:0' ? 'a live channel (shared tuner)'
      : /^https?:/i.test(i) ? redact(i)
      : i.startsWith('color=') || i.startsWith('anullsrc') ? 'generated picture'
      : i.split(/[\\/]/).pop() ?? i)).join(' + ')
    || '?'
  const cv = val('-c:v') ?? (args.includes('-vn') ? 'none' : undefined)
  const vf = val('-vf') ?? ''
  const height = /min\((\d+),ih\)/.exec(vf)?.[1]
  const enc: Record<string, string> = {
    libx264: 'H.264 (CPU)',
    h264_vaapi: 'H.264 (VAAPI GPU)',
    h264_nvenc: 'H.264 (NVIDIA GPU)',
    h264_qsv: 'H.264 (Intel Quick Sync)',
    h264_videotoolbox: 'H.264 (VideoToolbox)',
    h264_amf: 'H.264 (AMD GPU)',
  }
  const video = cv === 'copy' || cv === undefined ? 'kept as is'
    : cv === 'none' ? 'none'
    : `converted to ${enc[cv!] ?? cv}${height ? ` at up to ${height}p` : ''}${val('-b:v') ? `, ${val('-b:v')}bit/s` : ''}${val('-preset') ? `, preset ${val('-preset')}` : ''}`
      + (vf.includes('tonemap') ? ', HDR made SDR' : '')
      + (/(bwdif|yadif)=/.test(vf) ? ', deinterlaced where it is interlaced' : '')
      + (args.includes('-hwaccel') ? ', decoded on the graphics chip' : '')
  const ca = val('-c:a')
  const audio = ca === 'copy' ? 'kept as is'
    : ca === 'aac' ? `converted to AAC${val('-ac') ? ` ${val('-ac') === '2' ? 'stereo' : val('-ac') + ' ch'}` : ''}${val('-b:a') ? ` ${val('-b:a')}` : ''}`
    : ca ? `converted to ${ca}`
    : args.includes('-an') ? 'none'
    : 'kept as is'
  const fmt = val('-f') ?? '?'
  const out = args[args.length - 1]
  const output =
    `${({ mpegts: 'MPEG-TS', mp4: 'MP4 (fragmented)', webvtt: 'WebVTT subtitles', hls: 'HLS' } as Record<string, string>)[fmt] ?? fmt}${out?.startsWith('pipe:') ? ' to the player' : out ? ' to ' + out.split(/[\\/]/).pop() : ''}`
  const seek = val('-ss')
  return { input: input + (seek ? ` (from ${Math.round(Number(seek))} s)` : ''), video, audio, output }
}

/**
 * What ffmpeg or ffprobe is told, with an address as it is asked for. What a playlist says to ask with stands behind
 * the address (core lib/streamHeaders.ts), and goes before the server's own.
 */
export function askingAs (args: string[]): string[] {
  const at = args.findIndex((a) => /^https?:\/\/.*#\|/i.test(a))
  if (at < 0) return args
  const { url, headers: { 'user-agent': agent, ...rest } } = headersIn(args[at])
  const before = args.slice(0, at)
  const i = before.lastIndexOf('-user_agent')
  if (agent && i >= 0) before[i + 1] = agent
  const more = agent && i < 0 ? ['-user_agent', agent] : []
  const lines = Object.entries(rest).map(([k, v]) => `${k}: ${v}\r\n`).join('')
  if (lines) more.push('-headers', lines)
  before.splice(before[at - 1] === '-i' ? at - 1 : at, 0, ...more)
  return [...before, url, ...askingAs(args.slice(at + 1))]
}

export function spawnFfmpeg (args: string[], meta: { label: string, kind: FfKind }, stdin = false): FfProc {
  const f = ff()
  if (!f.ok) {
    throw Object.assign(
      new Error('ffmpeg was not found. Install it (or set its path in the server settings) to convert audio, transcode and record.'),
      { status: 503 }
    )
  }
  // -stats_period arrived in ffmpeg 4.4; older ones report progress at their own pace
  const m = /^n?(\d+)\.(\d+)/.exec(f.version ?? '')
  const modern = !m || Number(m[1]) > 4 || (Number(m[1]) === 4 && Number(m[2]) >= 4)
  const full = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    modern ? 'level+warning' : 'error',
    '-progress',
    'pipe:2',
    ...(modern ? ['-stats_period', '1'] : []),
    ...askingAs(args),
  ]
  const p = spawn(f.ffmpeg, full, {
    stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }) as unknown as FfProc
  const id = ++jobSeq
  const job: FfJob = {
    id,
    ...meta,
    started: Date.now(),
    ...describe(args),
    command: redact(['ffmpeg', ...full].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')),
    stats: {},
    pid: p.pid,
  }
  running.set(id, job)
  procs.add(p)
  const out: string[] = []
  outputs.set(id, out)
  // stderr carries both ffmpeg's errors and its -progress key=value blocks (once a second)
  let err = ''
  let buf = ''
  // A graphics chip may turn out not to read a video after all. ffmpeg then goes through the whole of it,
  // an error or two for each picture, and nobody sees a thing: two seconds' worth of that is enough.
  const onChip = args.includes('-hwaccel')
  let missed = 0
  let gaveUp = false
  const PROGRESS =
    /^(frame|fps|stream_\d+_\d+_q|bitrate|total_size|out_time_us|out_time_ms|out_time|dup_frames|drop_frames|speed|progress)=/
  p.stderr.on('data', (d: Buffer) => {
    buf += d.toString()
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, ''); buf = buf.slice(nl + 1)
      if (!PROGRESS.test(line)) {
        if (!line.trim()) continue
        if (onChip && !gaveUp && /Decoding error|failed to decode picture/.test(line) && ++missed >= 100) {
          gaveUp = true
          p.kill('SIGKILL')
        }
        const clean = redact(line).replace(/ @ 0x[0-9a-f]+\]/g, "]")
        out.push(`${new Date().toLocaleTimeString([], { hour12: false })}  ${clean}`)
        if (out.length > MAX_OUT) out.splice(0, out.length - MAX_OUT)
        job.logLines = (job.logLines ?? 0) + 1
        // Errors only feed the messages people see; warnings are just for the output view
        if (!modern || /\[(error|fatal|panic)\]/.test(line)) {
          err = (err + clean.replace(/\s*\[(error|fatal|panic)\]\s*/, ' ').trim() + '\n').slice(-4000)
        }
        continue
      }
      const eq = line.indexOf('=')
      const k = line.slice(0, eq), v = line.slice(eq + 1).trim()
      const st = job.stats
      if (k === 'fps') st.fps = Number(v) || 0
      else if (k === 'speed') st.speed = parseFloat(v) || undefined
      else if (k === 'bitrate') st.bitrate = v === 'N/A' ? undefined : v
      else if (k === 'out_time_us') st.outTime = Number(v) / 1e6 || st.outTime
      else if (k === 'frame') {
        if (Number(v) > (st.frames ?? 0)) missed = 0
        st.frames = Number(v)
      }
      else if (k === 'total_size') st.size = Number(v) || st.size
      else if (k === 'drop_frames') st.dropped = Number(v)
      else if (k === 'dup_frames') st.dup = Number(v)
    }
  })
  // A program that can't be started (deleted since it was found, no permission, too many processes)
  // reports 'error' and never 'exit'. Everything that waits for ffmpeg waits for 'exit', so it is
  // reported as one: nothing is left holding a provider connection for a process that never ran.
  let started = true
  p.on('error', (e) => {
    err += `ffmpeg could not be started: ${e.message}\n`
    if (p.pid === undefined && started) { started = false; p.emit('exit', 1, null) }
  })
  p.on('exit', (code, sig) => {
    running.delete(id)
    procs.delete(p)
    ending.delete(id)
    job.ended = Date.now()
    job.exitCode = code
    const failed = gaveUp || (!!code && code !== 255 && !sig)
    if (failed) job.error = err.trim().split('\n').slice(-6).join('\n')
    finished.unshift(job)
    if (finished.length > 40) { for (const j of finished.splice(40)) outputs.delete(j.id) }
    if (failed) ffLog('warn', `ffmpeg (${meta.label}) exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`)
  })
  const told = p as Told
  told.lastError = () => err
  told.ending = () => { ending.add(id) }
  told.brokeOff = () => gaveUp || (!!p.exitCode && p.exitCode !== 255)
  return p
}

type Told = FfProc & { lastError?: () => string, brokeOff?: () => boolean, ending?: () => void }
export const lastError = (p: FfProc) => (p as Told).lastError?.() ?? ''
/**
 * Is it the file that couldn't be had, rather than what was to be done with it? Providers refuse a
 * connection now and then (HTTP 458 and the like), for a moment after another one closed.
 */
export const refused = (err: string) => /4XX|458|429|509|refused|Connection reset|End of file/i.test(err)
/** …because all its streams are in use (ffmpeg has no name for 458) */
export const refusedAsFull = (err: string) => /4XX Client Error, but not|HTTP error (458|429|509)/.test(err)
/** It ended by itself with an error (or was no use), rather than because it was done or told to stop */
export const brokeOff = (p: FfProc) => (p as Told).brokeOff?.() ?? false

/** How many there are, without those that are just ending */
export function countRunning (kind: 'transcode') {
  let n = 0
  for (const r of running.values()) if (r.kind === kind && !ending.has(r.id)) n++
  return n
}

export function kill (p: FfProc | null | undefined) {
  if (!p || p.exitCode !== null) return
  ;(p as Told).ending?.()
  try { p.stdin?.destroy() } catch { /* ignore */ }
  try { p.kill('SIGTERM') } catch { /* ignore */ }
  const t = setTimeout(() => { try { if (p.exitCode === null) p.kill('SIGKILL') } catch { /* ignore */ } }, 3000)
  t.unref?.()
}

/** The server stops: every one of them ends now. Those that write to files would go on without it. */
export function killAll () {
  for (const p of procs) try { p.kill('SIGKILL') } catch { /* it has ended */ }
}

// Encoding video on the graphics chip: which kinds this computer offers, tried out before they are used.

import { spawn } from 'node:child_process'
import { ff } from './ffmpeg'

// ffmpeg can be built with an encoder (NVIDIA's, say) on a computer without that hardware. A
// fraction-of-a-second test encode with each one tells which actually work here.

export type HwKind = 'vaapi' | 'nvenc' | 'qsv' | 'videotoolbox' | 'amf'
export const HW_ENCODER: Record<HwKind, string> = {
  vaapi: 'h264_vaapi',
  nvenc: 'h264_nvenc',
  qsv: 'h264_qsv',
  videotoolbox: 'h264_videotoolbox',
  amf: 'h264_amf',
}
/** true = works, false = built in but fails here, absent = not built into this ffmpeg (or still testing) */
let hwTested: {
  key: string
  result: Partial<Record<HwKind, boolean>>
  errors: Partial<Record<HwKind, string>>
  done: boolean
}
  | null =
  null
/** Which encoders can exist on this kind of computer at all */
const HW_PLATFORM: Record<HwKind, NodeJS.Platform[]> = {
  videotoolbox: ['darwin'],
  amf: ['win32'],
  vaapi: ['linux'],
  nvenc: ['win32', 'linux'],
  qsv: ['win32', 'linux'],
}
export const hwPossible = (k: HwKind) => HW_PLATFORM[k].includes(process.platform)

/** Runs ffmpeg for a moment to see whether something works here: did it, what came out, and what it said if not */
export function tryFfmpeg (args: string[], input?: Buffer): Promise<{ ok: boolean, out: Buffer, err: string }> {
  return new Promise((resolve) => {
    const p = spawn(ff().ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const out: Buffer[] = []
    let err = ''
    const end = (ok: boolean) => { clearTimeout(t); resolve({ ok, out: Buffer.concat(out), err }) }
    const t = setTimeout(() => {
      p.kill('SIGKILL')
      err ||= 'timed out'
      end(false)
    }, 15_000)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-600) })
    // (it may be done before it has read everything)
    p.stdin.on('error', () => undefined)
    p.stdin.end(input)
    p.on('error', (e) => { err ||= e.message; end(false) })
    p.on('close', (code) => end(code === 0))
  })
}

export function hwStatus (vaapiDevice: string) {
  const f = ff()
  const key = `${f.ffmpeg}|${f.version}|${vaapiDevice}`
  if (hwTested?.key !== key) {
    hwTested = { key, result: {}, errors: {}, done: false }
    const run = hwTested
    void (async () => {
      for (const kind of Object.keys(HW_ENCODER) as HwKind[]) {
        if (!f.encoders.has(HW_ENCODER[kind]) || !hwPossible(kind)) continue
        const dev = kind === 'vaapi' ? ['-vaapi_device', vaapiDevice || '/dev/dri/renderD128'] : []
        // A realistic picture (720p, the usual colour format): some encoders refuse tiny frames
        const vf = kind === 'vaapi' ? ['-vf', 'format=nv12,hwupload'] : ['-pix_fmt', 'yuv420p']
        const { ok, err } = await tryFfmpeg([
          ...dev, '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-frames:v', '15',
          ...vf, '-c:v', HW_ENCODER[kind], '-b:v', '3M', '-f', 'null', '-',
        ])
        if (hwTested !== run) return
        run.result[kind] = ok
        if (!ok) run.errors[kind] = err.trim().split('\n').filter(Boolean).pop() || 'failed'
      }
      run.done = true
    })()
  }
  return {
    built: (Object.keys(HW_ENCODER) as HwKind[]).filter((k) => f.encoders.has(HW_ENCODER[k])),
    possible: (Object.keys(HW_ENCODER) as HwKind[]).filter(hwPossible),
    works: hwTested.result,
    errors: hwTested.errors,
    tested: hwTested.done,
  }
}

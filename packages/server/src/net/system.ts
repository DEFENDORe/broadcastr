// How the computer running the server is doing: processor, memory, network, graphics and disk.
// Activity → Server shows it as live charts.
//
// Sampled every 2 seconds while an admin is looking (and every 10 seconds otherwise, so the charts
// have the last quarter of an hour behind them when someone opens the page). The graphics card is
// only asked while someone is looking: on some systems that means running a small program.
//
// Where each figure comes from:
//   processor  all systems: Node's own per-core counters. Broadcastr's share is the server plus the
//              ffmpeg jobs it started (Linux: /proc; Mac: ps; Windows: the server only)
//   memory     Linux: MemAvailable; Mac: vm_stat (what Activity Monitor calls Memory Used);
//              Windows: Node's free memory
//   network    Linux: /proc/net/dev; Mac: netstat -ib; Windows: netstat -e (all adapters together)
//   graphics   NVIDIA (Linux, Windows): nvidia-smi, including the video encoder; AMD on Linux: sysfs;
//              Mac: ioreg ("Device Utilization"). Intel on Linux and Windows without NVIDIA: not available
//   disk       the recordings folder's drive

import os from 'node:os'
import { readFileSync, statfsSync, readdirSync, existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'

export interface Sample {
  t: number
  /** Whole computer, 0–100 */
  cpu: number
  /** Broadcastr (server + its ffmpeg jobs), as a share of the whole computer, 0–100 */
  cpuApp: number
  memUsed: number
  memTotal: number
  /** Broadcastr's server process (ffmpeg jobs included where they can be measured) */
  memApp: number
  /** Bytes a second, whole computer (undefined where it can't be read) */
  netIn?: number
  netOut?: number
  /** Bytes a second broadcastr is taking in from providers (live channels) */
  appIn: number
  gpu?: GpuSample[]
  load: number
}

export interface GpuSample {
  name: string
  busy?: number
  encoder?: number
  decoder?: number
  memUsed?: number
  memTotal?: number
  temp?: number
}

export interface SystemInfo {
  platform: string
  os: string
  arch: string
  cpuModel: string
  cores: number
  memTotal: number
  node: string
  hostname: string
  uptime: number
  serverUptime: number
  disks: { label: string, path: string, free: number, total: number }[]
  /** What can't be measured on this computer, in words */
  notes: string[]
}

const HISTORY_MS = 15 * 60_000
const FAST = 2000
const SLOW = 10_000

const run = (cmd: string, args: string[], timeout = 1500) => new Promise<string>((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, out) =>
    resolve(err ? '' : String(out)))
})

// ---------------------------------------------------------------- processor

let cpuPrev = cpuTimes()
function cpuTimes () {
  let idle = 0, total = 0
  for (const c of os.cpus()) {
    const t = c.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}
function cpuNow (): number {
  const cur = cpuTimes()
  const di = cur.idle - cpuPrev.idle, dt = cur.total - cpuPrev.total
  cpuPrev = cur
  return dt > 0 ? Math.max(0, Math.min(100, (1 - di / dt) * 100)) : 0
}

let appPrev = { t: Date.now(), usage: process.cpuUsage() }
/** ms of processor time used by each ffmpeg job so far (by process id) */
const childPrev = new Map<number, number>()

async function childCpu (pids: number[]): Promise<{ ms: Map<number, number>, rss: number }> {
  const ms = new Map<number, number>()
  let rss = 0
  if (!pids.length) return { ms, rss }
  if (process.platform === 'linux') {
    const tick = 100 // USER_HZ: 100 on every Linux the server runs on
    for (const pid of pids) {
      try {
        const st = readFileSync(`/proc/${pid}/stat`, 'utf8')
        const f = st.slice(st.lastIndexOf(')') + 2).split(' ')
        ms.set(pid, (Number(f[11]) + Number(f[12])) * 1000 / tick)
        rss += Number(f[21]) * 4096
      } catch { /* finished */ }
    }
  } else if (process.platform === 'darwin') {
    const out = await run('ps', ['-o', 'pid=,time=,rss=', '-p', pids.join(',')])
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(\d+)/.exec(line)
      if (!m) continue
      const secs = Number(m[2] ?? 0) * 86400 + Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5])
      ms.set(Number(m[1]), secs * 1000)
      rss += Number(m[6]) * 1024
    }
  }
  return { ms, rss }
}

// ---------------------------------------------------------------- memory

async function memory (): Promise<{ used: number, total: number }> {
  const total = os.totalmem()
  if (process.platform === 'linux') {
    try {
      const m = /MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))
      if (m) return { used: total - Number(m[1]) * 1024, total }
    } catch { /* fall through */ }
  }
  if (process.platform === 'darwin') {
    // Activity Monitor's "Memory Used": app memory + wired + compressed (free memory on a Mac is
    // mostly file cache, so total minus free would always look nearly full)
    const out = await run('vm_stat', [])
    const page = Number(/page size of (\d+)/.exec(out)?.[1] ?? 4096)
    const get = (name: string) => {
      const m = new RegExp(`${name}:\\s+(\\d+)`).exec(out)
      return m ? Number(m[1]) : undefined
    }
    const wired = get('Pages wired down'), comp = get('Pages occupied by compressor') ?? 0
    const anon = get('Anonymous pages'), purge = get('Pages purgeable') ?? 0, active = get('Pages active')
    const app = anon !== undefined ? anon - purge : active
    if (wired !== undefined && app !== undefined) return { used: Math.min(total, (app + wired + comp) * page), total }
  }
  return { used: total - os.freemem(), total }
}

// ---------------------------------------------------------------- network

const SKIP_IF = /^(lo|utun|awdl|llw|gif|stf|anpi|bridge|ap\d|docker|veth|br-|virbr|tun|tap|wg)/

async function netTotals (): Promise<{ rx: number, tx: number } | undefined> {
  if (process.platform === 'linux') {
    try {
      let rx = 0, tx = 0
      for (const line of readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
        const [name, rest] = line.split(':')
        if (!rest || SKIP_IF.test(name.trim())) continue
        const f = rest.trim().split(/\s+/).map(Number)
        rx += f[0]; tx += f[8]
      }
      return { rx, tx }
    } catch { return undefined }
  }
  if (process.platform === 'darwin') {
    const out = await run('netstat', ['-ibn'])
    if (!out) return undefined
    let rx = 0, tx = 0, any = false
    for (const line of out.split('\n').slice(1)) {
      if (!line.includes('<Link#')) continue
      const f = line.trim().split(/\s+/)
      if (SKIP_IF.test(f[0])) continue
      // the last seven columns: Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
      const t = f.slice(-7)
      const ib = Number(t[2]), ob = Number(t[5])
      if (Number.isFinite(ib) && Number.isFinite(ob)) {
        rx += ib
        tx += ob
        any = true
      }
    }
    return any ? { rx, tx } : undefined
  }
  if (process.platform === 'win32') {
    // "Bytes   <received>   <sent>" (the first line of netstat -e with two large numbers)
    const out = await run('netstat', ['-e'], 2500)
    for (const line of out.split('\n')) {
      const n = line.trim().split(/\s+/).slice(1).map(Number)
      if (n.length === 2 && n.every((x) => Number.isFinite(x)) && n[0] > 1000) return { rx: n[0], tx: n[1] }
    }
  }
  return undefined
}

// ---------------------------------------------------------------- graphics

let nvidia: string | null | undefined
function findNvidiaSmi () {
  if (nvidia !== undefined) return nvidia
  const candidates = process.platform === 'win32'
    ? ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe']
    : ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi']
  nvidia = candidates.find((p) => existsSync(p)) ?? null
  return nvidia
}

async function gpus (): Promise<GpuSample[] | undefined> {
  const smi = process.platform !== 'darwin' ? findNvidiaSmi() : null
  if (smi) {
    const out = await run(smi, [
      '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
      '--format=csv,noheader,nounits',
    ])
    const list: GpuSample[] = out.trim().split('\n').filter(Boolean).map((l) => {
      const [name, busy, mu, mt, temp] = l.split(',').map((x) => x.trim())
      return {
        name,
        busy: num(busy),
        memUsed: num(mu) !== undefined ? num(mu)! * 1048576 : undefined,
        memTotal: num(mt) !== undefined ? num(mt)! * 1048576 : undefined,
        temp: num(temp),
      }
    })
    // The video encoder and decoder have their own load (what transcoding uses)
    const dmon = await run(smi, ['dmon', '-c', '1', '-s', 'u'], 3000)
    const lines = dmon.split('\n')
    const head = lines.find((l) => l.startsWith('#') && /\benc\b/.test(l))?.replace('#', '').trim().split(/\s+/)
    if (head) {
      for (const l of lines) {
        if (l.startsWith('#') || !l.trim()) continue
        const f = l.trim().split(/\s+/)
        const g = list[Number(f[head.indexOf('gpu')])]
        if (g) { g.encoder = num(f[head.indexOf('enc')]); g.decoder = num(f[head.indexOf('dec')]) }
      }
    }
    if (list.length) return list
  }
  if (process.platform === 'linux') {
    const out: GpuSample[] = []
    try {
      for (const card of readdirSync('/sys/class/drm').filter((c) => /^card\d+$/.test(c))) {
        const f = join('/sys/class/drm', card, 'device', 'gpu_busy_percent')
        if (!existsSync(f)) continue
        out.push({ name: 'AMD graphics', busy: num(readFileSync(f, 'utf8')) })
      }
    } catch { /* none */ }
    return out.length ? out : undefined
  }
  if (process.platform === 'darwin') {
    const out = await run('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])
    const list: GpuSample[] = []
    for (const block of out.split(/\n(?=\+-o )/)) {
      const cls = /^\+-o (\S+)/.exec(block.trim())?.[1] ?? ''
      const busy = /"Device Utilization %"\s*=\s*(\d+)/.exec(block)?.[1]
      if (busy === undefined) continue
      const name = /AGX/i.test(cls) ? 'Apple graphics'
        : /Intel/i.test(cls) ? 'Intel graphics'
        : /AMD|Radeon/i.test(cls) ? 'AMD graphics'
        : /NV|GeForce/i.test(cls) ? 'NVIDIA graphics'
        : 'Graphics'
      const mem = /"In use system memory"\s*=\s*(\d+)/.exec(block)?.[1]
        ?? /"vramUsedBytes"\s*=\s*(\d+)/.exec(block)?.[1]
      list.push({ name, busy: Number(busy), memUsed: mem ? Number(mem) : undefined })
    }
    return list.length ? list : undefined
  }
  return undefined
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').trim())
  return s !== undefined && String(s).trim() !== '' && Number.isFinite(n) ? n : undefined
}

// ---------------------------------------------------------------- the sampler

export class SystemStats {
  private history: Sample[] = []
  private timer?: ReturnType<typeof setTimeout>
  private watchedUntil = 0
  private netPrev?: { t: number, rx: number, tx: number }
  private gpuPrev?: GpuSample[]
  private busy = false
  private started = Date.now()

  constructor (private opts: {
    /** process ids of the ffmpeg jobs running now */
    ffmpegPids: () => number[]
    /** bytes a second coming in from providers */
    appIn: () => number
    /** folders worth showing the free space of */
    disks: () => { label: string, path: string }[]
  }) {}

  start () { this.tick(); return this }
  stop () { clearTimeout(this.timer) }

  /** An admin is looking: sample often (and the graphics card too) for the next minute and a half */
  watch () {
    const wasIdle = Date.now() > this.watchedUntil
    this.watchedUntil = Date.now() + 90_000
    if (wasIdle) { clearTimeout(this.timer); this.tick() }
  }

  since (t: number) { return this.history.filter((s) => s.t > t) }

  private async tick () {
    clearTimeout(this.timer)
    const watched = Date.now() < this.watchedUntil
    this.timer = setTimeout(() => this.tick(), watched ? FAST : SLOW)
    this.timer.unref?.()
    if (this.busy) return
    this.busy = true
    try { this.history.push(await this.sample(watched)) } catch { /* skip this one */ } finally { this.busy = false }
    const cut = Date.now() - HISTORY_MS
    while (this.history.length && this.history[0].t < cut) this.history.shift()
  }

  private async sample (watched: boolean): Promise<Sample> {
    const t = Date.now()
    const cores = os.cpus().length || 1
    const cpu = cpuNow()
    // Broadcastr: the server's own time plus its ffmpeg jobs' time since the last sample
    const usage = process.cpuUsage()
    const elapsed = Math.max(1, t - appPrev.t)
    let appMs = (usage.user - appPrev.usage.user + usage.system - appPrev.usage.system) / 1000
    appPrev = { t, usage }
    const pids = this.opts.ffmpegPids()
    const kids = await childCpu(pids)
    for (const [pid, ms] of kids.ms) {
      const before = childPrev.get(pid)
      if (before !== undefined) appMs += Math.max(0, ms - before)
    }
    for (const pid of [...childPrev.keys()]) if (!kids.ms.has(pid)) childPrev.delete(pid)
    for (const [pid, ms] of kids.ms) childPrev.set(pid, ms)
    const cpuApp = Math.max(0, Math.min(cpu || 100, appMs / elapsed / cores * 100))

    const mem = await memory()
    const net = await netTotals()
    let netIn: number | undefined, netOut: number | undefined
    if (net) {
      if (this.netPrev && net.rx >= this.netPrev.rx && net.tx >= this.netPrev.tx) {
        const secs = (t - this.netPrev.t) / 1000
        netIn = (net.rx - this.netPrev.rx) / secs
        netOut = (net.tx - this.netPrev.tx) / secs
      }
      this.netPrev = { t, ...net }
    }
    if (watched) this.gpuPrev = await gpus()
    return {
      t, cpu: round(cpu), cpuApp: round(cpuApp), memUsed: mem.used, memTotal: mem.total,
      memApp: process.memoryUsage().rss + kids.rss, netIn, netOut, appIn: Math.round(this.opts.appIn()),
      gpu: watched ? this.gpuPrev : undefined, load: round(os.loadavg()[0]),
    }
  }

  /** The drives in use, and the room on them */
  drives (): SystemInfo['disks'] {
    const disks: SystemInfo['disks'] = []
    const seen = new Set<string>()
    for (const d of this.opts.disks()) {
      try {
        const s = statfsSync(d.path)
        const key = `${s.blocks}:${s.bsize}:${s.bfree}`
        if (seen.has(key)) continue // the same drive
        seen.add(key)
        disks.push({ ...d, free: s.bavail * s.bsize, total: s.blocks * s.bsize })
      } catch { /* folder not there yet */ }
    }
    return disks
  }

  info (): SystemInfo {
    const disks = this.drives()
    const notes: string[] = []
    if (process.platform === 'win32') {
      notes.push('On Windows, broadcastr\'s processor figure is the server only (not its ffmpeg jobs).')
    }
    if (!this.gpuPrev?.length) {
      notes.push(process.platform === 'darwin'
        ? 'The graphics card didn\'t report how busy it is.'
        : 'Graphics load isn\'t available on this computer (it needs an NVIDIA card with its driver, or AMD graphics on Linux).')
    } else if (process.platform === 'darwin') {
      notes.push('On a Mac, video encoding uses a separate media engine that the graphics figure doesn\'t always include. ffmpeg\'s speed (on the Now tab) tells you whether it is keeping up.')
    }
    return {
      platform: process.platform,
      os: `${osName()} ${os.release()}`,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model?.replace(/\s+/g, ' ').trim() ?? '',
      cores: os.cpus().length,
      memTotal: os.totalmem(),
      node: process.versions.node,
      hostname: os.hostname(),
      uptime: os.uptime(),
      serverUptime: (Date.now() - this.started) / 1000,
      disks,
      notes,
    }
  }
}

const round = (n: number) => Math.round(n * 10) / 10
const osName = () =>
  ({ darwin: 'macOS (Darwin)', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[process.platform]
    ?? process.platform

// Activity → Server: how the computer running the server is doing (server/src/net/system.ts).
// Polled every 2 seconds while something on screen shows it; only new samples are fetched.

import { useEffect } from 'react'
import { get } from '../backend/http'
import { createStore, useStore } from '../lib/store'

export interface GpuSample {
  name: string
  busy?: number
  encoder?: number
  decoder?: number
  memUsed?: number
  memTotal?: number
  temp?: number
}
export interface Sample {
  t: number
  cpu: number
  cpuApp: number
  memUsed: number
  memTotal: number
  memApp: number
  netIn?: number
  netOut?: number
  appIn: number
  gpu?: GpuSample[]
  load: number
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
  notes: string[]
  version: string
  ffmpeg: string | null
  encoder: string
}
export interface FfBrief { id: number, label: string, kind: string, video: string, speed?: number, fps?: number }

interface State { samples: Sample[], info: SystemInfo | null, ffmpeg: FfBrief[], clients: number, error: string | null }
const systemStore = createStore<State>({ samples: [], info: null, ffmpeg: [], clients: 0, error: null })

const KEEP_MS = 15 * 60_000
let users = 0
let timer: ReturnType<typeof setTimeout> | undefined
let infoAt = 0

async function poll () {
  const s = systemStore.get()
  const last = s.samples[s.samples.length - 1]?.t ?? 0
  // the details (disks, uptime) now and then; the samples every time
  const fresh = !s.info || Date.now() - infoAt > 30_000
  try {
    const r = await get<{
      samples: Sample[]
      info?: SystemInfo
      ffmpeg: FfBrief[]
      clients: number
    }>(`/api/admin/system${fresh ? '' : `?since=${last}`}`)
    const cut = Date.now() - KEEP_MS
    const merged = fresh ? r.samples : [...s.samples, ...r.samples]
    if (r.info) infoAt = Date.now()
    systemStore.set({
      samples: merged.filter((x) => x.t > cut),
      info: r.info ?? s.info,
      ffmpeg: r.ffmpeg,
      clients: r.clients,
      error: null,
    })
  } catch (e) {
    systemStore.set({ error: (e as Error).message })
  }
  if (users > 0) timer = setTimeout(poll, 2000)
}

/** Keeps the figures coming while the calling component is on screen */
export function useSystem<T> (sel: (s: State) => T): T {
  useEffect(() => {
    users++
    if (users === 1) { clearTimeout(timer); void poll() }
    return () => { users--; if (!users) clearTimeout(timer) }
  }, [])
  return useStore(systemStore, sel)
}

// ---- formatting

export function fmtMem (bytes: number | undefined) {
  if (bytes === undefined) return '–'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

/** The busiest graphics card, and what to show for it */
export function gpuOf (s: Sample | undefined) {
  const list = s?.gpu ?? []
  if (!list.length) return undefined
  return list.reduce((a, b) => ((b.busy ?? 0) + (b.encoder ?? 0) > (a.busy ?? 0) + (a.encoder ?? 0) ? b : a))
}

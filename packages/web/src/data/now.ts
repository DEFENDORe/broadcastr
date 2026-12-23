// What's playing on the server right now (GET /api/now), shared by Live TV (badges on channels
// people are watching), the player's "provider full" help and Activity. Refreshed when the server
// says streams changed, and every 15 s while something is open.

import { useEffect } from 'react'
import { createStore, useStore } from '../lib/store'
import { get } from '../backend/http'
import { appStore } from '../app/state'
import { useDataVersion } from '../lib/hooks'
import type { TunerInfo } from '@broadcastr/core/types'

export interface NowChannel { channelId: string, name: string, sourceId: string, viewers: number, recording: boolean }
export interface NowSource {
  id: string
  name: string
  limit: number
  inUse: number
  full: boolean
  /** Of those in use: how many end by themselves when this device asks for a channel */
  yours?: number
  users?: string[]
}
export interface NowSession {
  id: string
  userName?: string
  kind: string
  itemKind: string
  itemId: string
  sourceId?: string
  title: string
  started: number
  mode: string
  bytes: number
  client?: string
  /** The device it plays on */
  device?: string
}
export interface FfJob {
  id: number
  label: string
  kind: string
  started: number
  input: string
  video: string
  audio: string
  output: string
  command: string
  stats: {
    fps?: number
    speed?: number
    bitrate?: string
    outTime?: number
    frames?: number
    size?: number
    dropped?: number
    dup?: number
  }
  ended?: number
  exitCode?: number | null
  error?: string
  logLines?: number
}
export interface NowData {
  channels: NowChannel[]
  sources: NowSource[]
  /** admins only */
  tuners?: (TunerInfo & { viewerNames?: string[], input?: string })[]
  sessions?: NowSession[]
  ffmpeg?: FfJob[]
  ffmpegRecent?: FfJob[]
  recordings?: { id: string, title: string, channelName: string, until: number }[]
  clients?: number
  uptime?: number
  memory?: number
  load?: number
  cpus?: number
  at: number
}

const nowStore = createStore<NowData>({ channels: [], sources: [], at: 0 })
let users = 0
let timer: ReturnType<typeof setInterval> | null = null
let loading = false

export async function refreshNow () {
  if (loading || appStore.get().auth !== 'ok') return
  loading = true
  try {
    nowStore.set({ ...(await get<Omit<NowData, 'at'>>('/api/now')), at: Date.now() })
  } catch { /* offline: keep the last */ } finally {
    loading = false
  }
}

/** Subscribe while mounted (polls only while someone is looking) */
export function useNowData<S> (sel: (d: NowData) => S): S {
  const v = useDataVersion('tuners')
  useEffect(() => {
    users++
    if (!timer) timer = setInterval(() => { void refreshNow() }, 15_000)
    return () => { users--; if (!users && timer) { clearInterval(timer); timer = null } }
  }, [])
  useEffect(() => { void refreshNow() }, [v])
  return useStore(nowStore, sel)
}

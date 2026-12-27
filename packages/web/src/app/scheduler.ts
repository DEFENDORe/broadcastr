// Reminders and scheduled recordings. They run on the server (even with every app closed).
import type { Channel, Programme, Recording } from '@broadcastr/core/types'
import { backend } from '../backend'
import { bookRecording } from './clashes'
import { appStore, toast } from './state'
import { errMsg } from '@broadcastr/core/lib/util'

/** Sets a reminder or a recording, or takes it off. A recording that clashes with another asks what to do. */
export async function toggleSchedule (kind: 'remind' | 'record', ch: Channel, p: Pick<Programme, 'start'
  | 'stop' | 'title'> & { sub?: string }) {
  const set = async () => {
    // (somebody else's recording can't be taken off, for one, and most who press this wouldn't be told)
    try { await backend.toggleSchedule(kind, ch, p) } catch (e) { toast(errMsg(e), 'error') }
  }
  if (kind === 'record' && p.stop <= Date.now()) { await toggleSaving(ch, p); return }
  if (kind === 'remind' || (await scheduleState(ch.id, p.start)).record) { await set(); return }
  await bookRecording(ch.id, p, () => backend.toggleSchedule(kind, ch, p, true))
}

/** It has been shown already: the server fetches it from the provider's archive, or leaves it after all */
async function toggleSaving (ch: Channel, p: Pick<Programme, 'start' | 'stop' | 'title'> & { sub?: string }) {
  try {
    const on = await backend.toggleSchedule('record', ch, p)
    toast(
      on
        ? `${p.title} will be saved from catch-up as soon as your provider has a stream to spare. See Recordings → Coming up.`
        : `${p.title} will not be saved.`
    )
  } catch (e) { toast(errMsg(e), 'error') }
}

/**
 * Schedules as a lookup: `${channelId}|${start}` → kinds. Kept until the schedules change: the guide
 * asks for it for every programme the highlight passes over.
 */
let indexCache: { v: number, user: string | undefined, index: Promise<Map<string, Set<string>>> } | null = null
export function scheduleIndex () {
  const v = appStore.get().versions.schedules || 0
  const user = appStore.get().user?.id
  if (!indexCache || indexCache.v !== v || indexCache.user !== user) {
    const index = loadIndex()
    indexCache = { v, user, index }
    // A failed request is not an answer: ask again next time
    index.catch(() => { if (indexCache?.index === index) indexCache = null })
  }
  return indexCache.index
}

let makingCache: { v: number, user: string | undefined, list: Promise<Recording[]> } | null = null
/** What the server is recording right now, whoever or whatever began it. Kept until the recordings change. */
export function beingRecorded () {
  const v = appStore.get().versions.recordings || 0
  const user = appStore.get().user?.id
  if (!makingCache || makingCache.v !== v || makingCache.user !== user) {
    const list = backend.recordings().then((all) => all.filter((r) => r.active))
    makingCache = { v, user, list }
    list.catch(() => { if (makingCache?.list === list) makingCache = null })
  }
  return makingCache.list
}

async function loadIndex () {
  const rows = (await backend.schedules()).filter((s) => s.status === 'pending' || s.status === 'active')
  const me = appStore.get().user?.id
  const map = new Map<string, Set<string>>()
  for (const r of rows) {
    if (r.kind === 'remind' && r.userId && me && r.userId !== me) continue
    const k = `${r.channelId}|${r.start}`
    if (!map.has(k)) map.set(k, new Set())
    map.get(k)!.add(r.kind)
  }
  return map
}

/** Is this programme set to remind / record? */
export async function scheduleState (channelId: string, start: number) {
  const idx = await scheduleIndex()
  const s = idx.get(`${channelId}|${start}`)
  return { remind: !!s?.has('remind'), record: !!s?.has('record') }
}

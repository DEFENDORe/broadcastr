// This device as the remote: which others there are, the one being driven, and what is sent to it.
//
// Connected to a device, everything picked here, on any page, plays there (player.elsewhere), until it is
// let go of. What was playing here moves over when that was asked for. The other side is app/driven.ts; the
// remote itself is ui/Remote.tsx.

import { positionNow, type RemoteCommand, type RemoteDevice, type RemoteItem } from '@broadcastr/core/remote'
import { api, enc, get } from '../backend/http'
import { createStore, useStore } from '../lib/store'
import { withUnlock } from '../ui/PinPrompt'
import { errMsg } from '@broadcastr/core/lib/util'
import { player } from '../player/controller'
import { itemTitle, playerStore, watching, type PlayItem } from '../player/state'
import { navStore } from './nav'
import { toast } from './state'

interface Remotes {
  /** The profile's other devices that have broadcastr open */
  devices: RemoteDevice[]
  /** When that was heard (performance.now()): what plays there has gone on since */
  heard: number
  /** The one being driven, by its id */
  driving: string | null
  /** …and as it was last seen, for while its connection is away */
  last: RemoteDevice | null
}

const KEY = 'bcr.driving'
const kept = () => { try { return sessionStorage.getItem(KEY) } catch { return null } }
const keep = (id: string | null) => {
  try { if (id) sessionStorage.setItem(KEY, id); else sessionStorage.removeItem(KEY) } catch { /* storage off */ }
}

export const remotesStore = createStore<Remotes>({ devices: [], heard: 0, driving: kept(), last: null })
export const useRemotes = <S>(sel: (s: Remotes) => S) => useStore(remotesStore, sel)
/** The device being driven, if any */
export const drivenOf = (s: Remotes) => (s.driving ? s.devices.find((d) => d.id === s.driving) ?? s.last : null)
export const placeOf = (s: Remotes, d: RemoteDevice) =>
  (d.state ? positionNow(d.state, d.age + performance.now() - s.heard) : 0)

/** Somebody to tell has turned up */
const others = new Set<() => void>()
export function onOthers (fn: () => void) { others.add(fn) }

/** A device that is starting again is back within this (ms); longer, and it has been turned off */
const GONE = 10_000
let gone: ReturnType<typeof setTimeout> | undefined

/** The server's list of the others */
export function heardOf (devices: RemoteDevice[]) {
  const before = remotesStore.get()
  remotesStore.set({ devices, heard: performance.now() })
  const { driving } = before
  const there = devices.find((d) => d.id === driving)
  if (there) {
    clearTimeout(gone)
    gone = undefined
    remotesStore.set({ last: there })
  } else if (driving && !gone) {
    gone = setTimeout(() => {
      gone = undefined
      const s = remotesStore.get()
      if (s.driving !== driving) return
      if (s.last) toast(`${s.last.name} isn't connected any more. What you pick plays here again.`)
      stopDriving()
    }, GONE)
  }
  letGoIdle()
  if (devices.some((d) => !before.devices.some((b) => b.id === d.id))) others.forEach((fn) => fn())
}

/** Nothing on there and nothing asked of it for this long (ms): nobody remembers that this device controls it */
const IDLE = 1_800_000
let used = Date.now()
function letGoIdle () {
  const s = remotesStore.get()
  const there = drivenOf(s)
  // (while something plays there it is in use, however long ago anything was last asked of it: a film watched
  // to its end without touching the phone had it let go the moment the film was over)
  if (there?.state?.item) used = Date.now()
  if (!there || there.state?.item || Date.now() - used < IDLE) return
  stopDriving()
  toast(`No longer controlling ${there.name}, as nothing has been on there for a while. What you pick plays here.`)
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) letGoIdle() })

/** Connected to the server (again): who is there? */
export const lookAround = () => get<RemoteDevice[]>('/api/remotes').then(heardOf).catch(() => undefined)

// ---------------------------------------------------------------- Sending

// One after the other: two requests at once may arrive the wrong way round, and then "let go" comes
// before "held"
let before: Promise<unknown> = Promise.resolve()

/** Sends the driven device a command. False: it didn't arrive (and somebody has been told why). */
export function tell (command: RemoteCommand, id = remotesStore.get().driving): Promise<boolean> {
  if (!id) return Promise.resolve(false)
  used = Date.now()
  const sent = before.then(async () => {
    const send = async () => {
      // (AbortSignal.timeout is too new for some TV boxes)
      const late = new AbortController()
      const timer = setTimeout(() => late.abort(), 6000)
      try {
        await api(`/api/remotes/${enc(id)}`, { method: 'POST', json: command, signal: late.signal })
      } finally { clearTimeout(timer) }
    }
    try {
      // (a Chromecast has nothing to type a PIN on: it is asked for here)
      await withUnlock(send)
      return true
    } catch (e) {
      toast((e as Error).name === 'AbortError' ? "The server isn't answering." : errMsg(e), 'error')
      return false
    }
  })
  before = sent
  return sent
}

/** An item as another device can look it up */
export function itemRef (item: PlayItem): RemoteItem {
  switch (item.kind) {
    case 'live': return { kind: 'live', id: item.channel.id }
    case 'movie': return { kind: 'movie', id: item.movie.id }
    case 'recording': return { kind: 'recording', id: item.recording.id }
    case 'episode': return { kind: 'episode', id: item.episode.id, series: item.series.id }
    case 'catchup': {
      const { start, stop, title } = item.programme
      return { kind: 'catchup', id: item.channel.id, start, stop, title, from: item.from }
    }
  }
}

/** The group on show in the guide, when it is a channel from there */
const groupHere = (item: PlayItem) =>
  item.kind === 'live' && navStore.get().view === 'live'
    ? localStorage.getItem('broadcastr.liveGroup') ?? undefined
    : undefined

// Whatever is picked here plays there
player.elsewhere = (item, { at, lineup }) => {
  const there = drivenOf(remotesStore.get())
  if (!there) return false
  const ref = itemRef(item)
  if (lineup) ref.group = groupHere(item)
  void tell({ do: 'play', item: ref, at }).then((ok) => { if (ok) toast(`${itemTitle(item)} plays on ${there.name}`) })
  return true
}

/** From now on this one is driven. `bring`: what is playing here carries on there. */
export function drive (d: RemoteDevice, bring = false) {
  used = Date.now()
  const p = playerStore.get()
  const on = bring ? watching(p) : null
  let moved: RemoteCommand | undefined
  if (on) {
    // (one that is still loading may not know yet where it was left: the device over there will)
    const unknown = p.live || on.kind === 'catchup' || (p.status === 'loading' && !p.position)
    const seconds = unknown ? undefined : p.position / (p.timeshift ? 1000 : 1)
    const item = itemRef(on)
    item.group = groupHere(on)
    // (catch-up goes by the clock)
    if (on.kind === 'catchup') item.from = on.programme.start + Math.max(0, p.position) * 1000
    moved = { do: 'play', item, at: seconds === undefined ? undefined : Math.floor(seconds) }
  }
  remotesStore.set({ driving: d.id, last: d })
  keep(d.id)
  if (!moved) return
  // First let go of it here: there may be only the one stream
  player.stop()
  void tell(moved)
}

/** What is picked plays here again; what plays there goes on */
export function stopDriving () {
  clearTimeout(gone)
  gone = undefined
  keep(null)
  remotesStore.set({ driving: null, last: null })
}

/** The other way round: what plays there stops, and carries on here */
export async function bringHere () {
  const s = remotesStore.get()
  const there = drivenOf(s)
  const state = there?.state
  if (!there || !state?.item) return
  const at = Math.floor(placeOf(s, there) / (state.timeshift ? 1000 : 1))
  const ref = state.item.kind === 'catchup' ? { ...state.item, from: state.item.start! + at * 1000 } : state.item
  const { findItem, lineup } = await import('./driven')
  const item = await findItem(ref).catch(() => undefined)
  if (!item) { toast('That is no longer in the library or the channel list.', 'error'); return }
  if (!await tell({ do: 'player', what: 'stop' })) return
  stopDriving()
  void player.play(item, { mode: 'dock', at: state.live || ref.kind === 'catchup' ? undefined : at, here: true })
  // (or channel up and down went through whatever list was used here last)
  if (item.kind === 'live') void lineup(item)
}

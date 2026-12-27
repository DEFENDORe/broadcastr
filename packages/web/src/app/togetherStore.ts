// Watching together (app/together.ts): what the pages show of it, and what is set by hand and kept on the
// device. Whether this device keeps in step with another and how well, who keeps in step with it, how much
// earlier or later it plays for the sake of late loudspeakers, and whether it is silent meanwhile.

import { createStore, useStore } from '../lib/store'
import { player } from '../player/controller'

export interface Together {
  /** The device this one keeps in step with */
  with: { id: string, name: string } | null
  /** waiting: nothing plays there. loading there: its film is on the way. close: as near as this player can tell. */
  state: 'starting' | 'waiting' | 'loading there' | 'catching up' | 'in step' | 'close'
  /** How far off it is (ms; + ahead), when that can be told to the frame */
  off: number | null
  /** By hand: this device shows everything this much earlier (ms), for loudspeakers that are late */
  nudge: number
  /** While it keeps in step, this device is silent: the sound comes from the other one (kept on the device) */
  quiet: boolean
  /** This device leads: the devices that keep in step with it, by name */
  led: string[]
  /** …and it is hurrying to where one of them is, a phone that can't be steered */
  meeting: boolean
}

const NUDGE = 'bcr.together.nudge'
const savedNudge = () => {
  try { return Math.max(-500, Math.min(500, Number(localStorage.getItem(NUDGE)) || 0)) } catch { return 0 }
}
const QUIET = 'bcr.together.quiet'
const savedQuiet = () => { try { return localStorage.getItem(QUIET) === '1' } catch { return false } }
export const togetherStore = createStore<Together>({
  with: null, state: 'starting', off: null, nudge: savedNudge(), quiet: savedQuiet(), led: [],
  meeting: false,
})
export const useTogether = <S>(sel: (s: Together) => S) => useStore(togetherStore, sel)

/** The device whose picture is shown here (while nothing is on there, what plays here is this device's own) */
export const useMirrored = () => useTogether((t) => (t.state === 'waiting' ? null : t.with))

export function setNudge (ms: number) {
  const nudge = Math.max(-500, Math.min(500, Math.round(ms)))
  try { localStorage.setItem(NUDGE, String(nudge)) } catch { /* storage off or full */ }
  togetherStore.set({ nudge })
}

/**
 * What this device's sound was before it went silent for keeping in step; undefined: it didn't. (Muted because the
 * browser wanted a click first isn't muted by anybody.)
 */
let wasMuted: boolean | undefined
export const hush = (on: boolean) => {
  if (on && wasMuted === undefined) { wasMuted = player.video.muted && !player.refusedSound; player.silence(true) }
  if (!on && wasMuted !== undefined) { player.silence(false, wasMuted); wasMuted = undefined }
}
export function setQuiet (quiet: boolean) {
  try { localStorage.setItem(QUIET, quiet ? '1' : '0') } catch { /* storage off or full */ }
  togetherStore.set({ quiet })
  if (togetherStore.get().with) hush(quiet)
}

/** How well it keeps in step just now, in a few words */
export function inStepWords (t: Together): string {
  if (t.state === 'in step') return t.off === null ? 'in step' : `in step (${Math.abs(t.off)} ms)`
  if (t.state === 'close') return 'about in step'
  if (t.state === 'loading there') return 'waiting for the other device'
  if (t.state === 'waiting') return 'nothing plays there'
  return t.state
}

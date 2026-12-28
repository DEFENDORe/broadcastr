// Subtitles that come too early or too late: by how much each title's are moved, set by hand and kept on the device,
// and moving the lines that are on a track already.

import { createStore, useStore } from '../lib/store'
import { PerThing } from './perThing'

/** One press (s), and the furthest it goes */
export const SUB_STEP = 0.25
const FURTHEST = 60

const kept = new PerThing('bcr.subTiming', 100, (v): v is number => typeof v === 'number' && Math.abs(v) <= FURTHEST)
/** `delay`: seconds later than the file has them (less than nothing: earlier), for the title `id` */
const store = createStore({ id: '', delay: 0 })
export const useSubDelay = () => useStore(store, (s) => s.delay)

/** By how much this title's subtitles are moved (s) */
export function subDelayOf (id: string) {
  if (store.get().id !== id) store.set({ id, delay: kept.get(id) ?? 0 })
  return store.get().delay
}
export function keepSubDelay (id: string, delay: number) {
  const to = Math.round(Math.max(-FURTHEST, Math.min(FURTHEST, delay)) / SUB_STEP) * SUB_STEP
  kept.set(id, to || undefined)
  store.set({ id, delay: to })
}
export const delayName = (s: number) =>
  (s ? `${String(Math.abs(s)).replace(/^(\d+)$/, '$1.0')} s ${s > 0 ? 'later' : 'earlier'}` : 'As in the file')

type Line = Pick<TextTrackCue, 'startTime' | 'endTime'>
/** By how much the lines of a track were moved already */
const moved = new WeakMap<object, number>()

/** Moves the lines of a track to where they belong with this delay */
export function moveLines (track: { cues: ArrayLike<Line> | null }, delay: number) {
  // (one that is off keeps its lines to itself: they are moved when it is turned on)
  if (!track.cues) return
  const by = delay - (moved.get(track) ?? 0)
  moved.set(track, delay)
  // (the list is in order of the times, and changes with them: from the far end, or one would be moved twice)
  if (by) for (const c of Array.from(track.cues)) { c.startTime += by; c.endTime += by }
}

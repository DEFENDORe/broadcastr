// The short note over the picture: what a key just did.

import { createStore } from '../lib/store'

/** A short note over the picture saying what a key just did (volume, a skip) */
export const osdStore = createStore<{
  n: number
  text: string
  kind: 'volume' | 'back' | 'forward' | 'clock'
  level?: number
  /** a skip that hasn't landed yet: where it will (as `position`) */
  place?: number
}>({ n: 0, text: '', kind: 'volume' })
export function osd (text: string, kind: 'volume' | 'back' | 'forward', level?: number, place?: number) {
  osdStore.set({ n: Date.now(), text, kind, level, place })
}
/** The same, for what isn't a key of the player's own */
export const note = (text: string, kind: 'clock') => osdStore.set({ n: Date.now(), text, kind, place: undefined })
export const fmtSkip = (s: number) => s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

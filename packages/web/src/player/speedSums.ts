// The sums of the playing speed (speed.ts): which ones there are, what carries on to the next thing, and when it
// is more than comes in.

import { sameThing, type PlayItem } from './state'

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

/** The speed for what plays now, after what played before it */
export function nextRate (rate: number, before: PlayItem | null, now: PlayItem | null) {
  if (!now || now.kind === 'live') return 1
  if (sameThing(before, now)) return rate
  if (before?.kind === 'recording' && now.kind === 'recording') {
    return before.recording.title === now.recording.title ? rate : 1
  }
  return before?.kind === 'episode' && now.kind === 'episode' && before.series.id === now.series.id ? rate : 1
}

/** So many times dry within this long (ms): a provider that sends a film little faster than it plays */
const TIMES = 2, WITHIN = 60_000
export const tooFast = (dry: number[]) =>
  dry.length >= TIMES && dry[dry.length - 1] - dry[dry.length - TIMES] < WITHIN

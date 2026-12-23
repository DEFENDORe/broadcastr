// Where the player is, as the system's media controls count it: seconds from the start of what can be watched.
// The player itself counts a film in seconds, and live TV and recordings by the clock (ms).

import type { PlayerState } from './state'

type Place = Pick<PlayerState, 'live' | 'timeshift' | 'position' | 'duration' | 'bufferStart' | 'liveEdge'>

/** How far it is and how long it takes. Nothing for live TV, which has no end, or before the length is known. */
export function placeOf (p: Place): { position: number, duration: number } | undefined {
  if (p.live) return undefined
  const { position, duration } = p.timeshift
    ? { position: (p.position - p.bufferStart) / 1000, duration: (p.liveEdge - p.bufferStart) / 1000 }
    : p
  return duration > 0 && Number.isFinite(duration)
    ? { position: Math.min(Math.max(0, position), duration), duration }
    : undefined
}

/** The way back: what the player calls the place the system asks for */
export const seekTarget = (p: Place, seconds: number) => p.timeshift ? p.bufferStart + seconds * 1000 : seconds

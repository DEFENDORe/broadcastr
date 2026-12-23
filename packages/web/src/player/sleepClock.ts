// The sums behind the sleep timer, apart from the player so they can be tested: how long is left,
// and how loud it should still be. The timer itself is in sleep.ts.

/** The note that it is nearly time, and the sound going down (ms before the end) */
export const WARN = 60_000
export const FADE = 20_000

export interface SleepTimer {
  /** Stops at this time */
  at?: number
  /** Stops when what is playing is over */
  end?: boolean
  /**
   * With `end`, on live TV: the programme meant. It stays that one when the next begins, or the end would never
   * come.
   */
  programme?: { channelId: string, stop: number }
}

/** Milliseconds left, or null when that isn't measured in time (the end of a film: the player says when) */
export function timeLeft (
  t: SleepTimer,
  now: number, /** live TV that was paused or rewound: the time being watched */
  watched: number
): number | null {
  if (t.at) return t.at - now
  // Somebody an hour behind live sees their programme end an hour later
  if (t.programme) return t.programme.stop - (watched || now)
  return null
}

/** How much of the volume is left, from 1 down to 0 over the last stretch */
export const loudness = (left: number) => Math.min(1, Math.max(0, left / FADE))

/** "45 min", "1 h 30 min", "under a minute" */
export function inWords (left: number) {
  const min = Math.ceil(left / 60_000)
  if (min <= 1) return 'under a minute'
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
}

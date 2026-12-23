// How long a scoreboard that was just read is good for. A score only changes while a game is on: a day's board
// with nothing on needs reading again when something is about to start, and one that is all over hardly ever.
// Yesterday's and tomorrow's are read with today's every time, and were asked for again as often.

import type { Game } from './espn'

const SECOND = 1000
const MINUTE = 60 * SECOND
/** While a game is on, or is about to be (or should have begun by now and hasn't) */
export const LIVE = 30 * SECOND
/** How long before a game its board is watched closely: starts are moved, and the first minutes count */
const SOON = 30 * MINUTE
/** Games to come, none of them soon: times and channels change now and then */
const AHEAD = 15 * MINUTE
/** Everything on it is over (or nothing is on it) */
const OVER = 60 * MINUTE

export function boardGoodFor (games: Pick<Game, 'state' | 'start'>[], now: number): number {
  if (games.some((g) => g.state === 'in')) return LIVE
  const next = Math.min(...games.filter((g) => g.state === 'pre').map((g) => g.start))
  if (!Number.isFinite(next)) return OVER
  // (read again in time for it to be "soon")
  return Math.max(LIVE, Math.min(AHEAD, next - SOON - now))
}

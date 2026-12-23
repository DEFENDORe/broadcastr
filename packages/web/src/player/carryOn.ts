// Something that was playing and stopped goes on by itself, but from where? From the same place, the first time.
// When it stops there again that spot can't be played, and it goes on a little after it, further each time. Plain
// sums with no player to touch, so they can be tested (packages/web/test/carryOn.test.mjs).

import type { Programme } from '@broadcastr/core/types'
import { archiveFrom } from './reach'

/** Two stops this close together (s) are at the same place */
const SAME = 15
/** Having stopped at the same place this often before, there is no getting past it */
export const ENOUGH = 4

/** What stopped is asked for again after this long (ms), each time longer */
const RETRY_AFTER = [500, 3000, 8000, 15_000, 30_000, 60_000]
/** What played this recently (ms) is worth asking for again */
const LATELY = 120_000
/** ... and a channel whose provider, or this server, can't be reached at all: a router that starts again, an outage */
const OUTAGE = 30 * 60_000

/**
 * How long to wait before asking again for what stopped (ms), having done so `goes` times since it last played well,
 * `since` ms ago. Undefined: no more. `away`: nothing answers, so it isn't the channel, and it is asked for every
 * minute until the network is back. Before, two minutes without internet ended what somebody had left on all night.
 */
export function askAfter (goes: number, since: number, away: boolean): number | undefined {
  if (since >= (away ? OUTAGE : LATELY)) return undefined
  return RETRY_AFTER[away ? Math.min(goes, RETRY_AFTER.length - 1) : goes]
}

export class Breaks {
  private at = -Infinity
  private n = 0

  reset () { this.at = -Infinity; this.n = 0 }

  /** It stopped at `at` (s). How often it did so around there just before: 0 the first time. */
  count (at: number): number {
    this.n = Math.abs(at - this.at) < SAME ? this.n + 1 : 0
    this.at = at
    return this.n
  }
}

/** Where a film goes on (s) that stopped at `at`, having stopped there `n` times before */
export const filmFrom = (at: number, n: number) => at + (n ? 2 + 2 * n : 0)

/** The same for a programme from an archive, which goes by the minute (`at` and the answer: a time of day, in ms) */
export const programmeFrom = (programme: Programme, at: number, n: number) => archiveFrom(programme, at) + n * 60_000

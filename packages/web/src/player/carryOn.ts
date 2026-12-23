// Something that was playing and stopped goes on by itself, but from where? From the same place, the first time.
// When it stops there again that spot can't be played, and it goes on a little after it, further each time. Plain
// sums with no player to touch, so they can be tested (packages/web/test/carryOn.test.mjs).

import type { Programme } from '@broadcastr/core/types'
import { archiveFrom } from './reach'

/** Two stops this close together (s) are at the same place */
const SAME = 15
/** Having stopped at the same place this often before, there is no getting past it */
export const ENOUGH = 4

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

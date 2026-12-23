// Which channel was watched before this one: plain sums with no page to touch, so they can be tested
// (packages/web/test/trail.test.mjs). lastChannel.ts goes by it.

import type { Channel } from '@broadcastr/core/types'

/** A channel, and the list up and down went through */
export interface Place { channel: Channel, lineup: Channel[] }

/** Left sooner than this (ms), a channel was only passed on the way to another one */
const PASSED = 5000

/** The same channel, whichever of its versions (HD, SD …) plays */
export const sameChannel = (a: Channel, b: Channel) =>
  a.id === b.id || !!a.variants?.some((v) => v.id === b.id) || !!b.variants?.some((v) => v.id === a.id)

export class Trail {
  last: Place | null = null
  private on: (Place & { since: number }) | null = null

  /** Something else plays from now on. Null: no channel (a film, or nothing at all). */
  moved (to: Place | null, now: number) {
    const from = this.on
    if (from && to && sameChannel(from.channel, to.channel)) {
      this.on = { ...to, since: from.since }
      return
    }
    // (going back to the last one always swaps the two, however short the visit)
    const back = !!to && !!this.last && sameChannel(to.channel, this.last.channel)
    if (from && (back || now - from.since >= PASSED)) this.last = { channel: from.channel, lineup: from.lineup }
    this.on = to && { ...to, since: now }
  }
}

/** The channel with this number: in the first list that has one */
export function byNumber (num: number, lists: Channel[][]): Place | undefined {
  for (const lineup of lists) {
    const channel = lineup.find((c) => c.num === num) ?? lineup.find((c) => c.variants?.some((v) => v.num === num))
    if (channel) return { channel, lineup }
  }
  return undefined
}

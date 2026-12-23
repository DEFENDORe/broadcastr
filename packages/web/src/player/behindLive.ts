// Is a channel being watched live, or has somebody gone back in it? How far the picture is behind can't say: every
// channel starts a few seconds back, at the next whole picture before that, and many providers send a good dozen
// seconds at once to begin with, which are then in hand all along. So what counts is what the person did: the
// pauses and the steps back, added up. Plain sums with no player to touch, so they can be tested
// (packages/web/test/behindLive.test.mjs); controller.ts says what happens.

/** Less than this (ms) is no going back: a pause by mistake, the last bit of the bar */
const SLIP = 5000
/** This far behind (ms) it isn't live any more, whatever the reason: a channel that kept stopping, a laptop asleep */
const FAR = 60_000

export class BehindLive {
  /** How much of it the person chose (ms) */
  private chosen = 0
  private paused = false
  private looked = 0

  /** It starts at live, or goes back there */
  reset () { this.chosen = 0; this.paused = false }

  /** Somebody jumped by this much (ms, back is less than nothing), to this far from the newest there is */
  moved (by: number, left: number) { this.chosen = left < SLIP ? 0 : Math.max(0, this.chosen - by) }

  /** Looked at again and again while it plays. `behind`: how far it is from the newest there is (ms) */
  atLive (now: number, paused: boolean, behind: number) {
    if (paused && this.paused) this.chosen += now - this.looked
    this.paused = paused
    this.looked = now
    return this.chosen < SLIP && behind < FAR
  }
}

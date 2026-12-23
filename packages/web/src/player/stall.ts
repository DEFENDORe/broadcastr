// Is the picture standing still, and what gets it going again? A browser that meets a hole in what it
// was given waits at its edge for ever, though what comes after the hole is right there. So the time on
// screen is looked at twice a second, and when it should be moving and isn't, the gentlest thing that
// can help is tried first. Plain sums with no player to touch, so they can be tested
// (packages/web/test/stall.test.mjs); controller.ts looks, and does what comes out.

export interface Look {
  /** Any clock, in ms */
  now: number
  /** The time on screen, in seconds */
  time: number
  /** Nobody paused it, it has started, and nothing is being jumped to */
  running: boolean
  /** What is in hand: [from, to] in seconds */
  ranges: [number, number][]
  /** There is more to be had than is in hand (the server has gone on) */
  more: boolean
  /**
   * The browser says it can't go on, and has decoded neither picture nor sound since the picture stopped. That
   * is not a browser that is busy (one that catches up after a skip decodes all the while): it is stuck.
   */
  dead?: boolean
}

export type Cure =
  /** Over a hole, to here */
  | { do: 'jump', to: number }
  /** Start the player afresh at this place, a little further on each time */
  | { do: 'restart', tries: number }

/** How long (ms) it may stand still before each is tried */
const HOLE = 600
const ASLEEP = 2500
/** …and when the browser is known to be stuck (`dead`), which waiting doesn't cure */
const DEAD = 1000
const STARVED = 5000
/** Holes wider than this are not jumped over but played around, by starting afresh */
const WIDEST = 60
/** After a cure: this long to show that it helped, and this long of playing before it is forgotten */
const TAKES = 3500
const WELL = 8000

export class StallWatch {
  private at = -1
  private since = 0
  private cured = -Infinity
  private well = 0
  private nudges = 0
  private restarts = 0

  /** How long it has stood still (ms) */
  still (now: number) { return this.at < 0 ? 0 : now - this.since }

  /** Forget everything: something else is playing */
  reset () {
    this.at = -1
    this.cured = -Infinity
    this.nudges = this.restarts = 0
    this.well = 0
  }

  look (l: Look): Cure | null {
    if (!l.running) { this.at = -1; return null }
    if (this.at < 0 || Math.abs(l.time - this.at) > 0.01) {
      this.at = l.time
      this.since = l.now
      if (l.now - this.well > WELL) this.nudges = this.restarts = 0
      return null
    }
    const still = l.now - this.since
    if (still > HOLE) this.well = l.now
    if (l.now - this.cured < TAKES) return null
    const inside = l.ranges.find(([from, to]) => l.time >= from - 0.05 && l.time < to)
    const ahead = inside ? inside[1] - l.time : 0
    const next = l.ranges.find(([from]) => from > l.time + 0.01)
    if (ahead < 0.15 && next && next[0] - l.time < WIDEST) {
      return still > HOLE ? this.cure(l, { do: 'jump', to: next[0] + 0.05 }) : null
    }
    if (ahead > 0.8) {
      // Everything is there, and still nothing moves: a picture it stumbles over. Seen on a channel that had lost
      // a tenth of a second: seconds in hand, the browser waiting, nothing decoded, until it was nudged.
      if (still < (l.dead ? DEAD : ASLEEP)) return null
      if (this.nudges < 2) { this.nudges++; return this.cure(l, { do: 'jump', to: l.time + 0.2 * this.nudges }) }
      return this.restart(l)
    }
    return l.more && still > STARVED ? this.restart(l) : null
  }

  private cure (l: Look, what: Cure) { this.cured = l.now; return what }
  /** (it gets as long to come up as it had to fail) */
  private restart (l: Look) {
    this.nudges = 0
    this.at = -1
    return this.cure(l, { do: 'restart', tries: ++this.restarts })
  }
}

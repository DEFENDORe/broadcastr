// Can this device keep up with the picture? A cheap box or an old phone takes a 1080p channel at 60 pictures a
// second and shows half of them. The browser counts what it leaves out; when that goes on for a good while, the
// player asks for the same thing in 720p, and the server converts it. Plain sums, tested
// (packages/web/test/keepsUp.test.mjs); controller.ts looks, and does it. What needed it here is remembered.

import { rememberedIds } from '../lib/remembered'

/** Looked at in stretches of this long (ms) */
const STRETCH = 6000
/** A stretch is bad when this part of its pictures was never shown */
const LOST = 0.2
/** So many bad ones in a row, after a first stretch that doesn't count: starting is hard on everybody */
const BAD = 4

export class KeepsUp {
  private from: { at: number, shown: number, lost: number } | null = null
  private bad = -1

  /** Something else plays, or it stood still, or went somewhere else */
  reset () { this.from = null; this.bad = -1 }

  /**
   * `total`: pictures so far, `lost`: those of them left out; `steady`: playing at its own speed, on a page that
   * is on the screen. True: it can't keep up.
   */
  look (l: { now: number, total: number, lost: number, steady: boolean }): boolean {
    const f = this.from
    // (a count that went back is another video's)
    if (!l.steady || (f && (l.total < f.shown || l.now - f.at > STRETCH * 2))) { this.reset(); return false }
    if (!f) { this.from = { at: l.now, shown: l.total, lost: l.lost }; return false }
    if (l.now - f.at < STRETCH) return false
    const total = l.total - f.shown
    const part = total > 0 ? (l.lost - f.lost) / total : 0
    this.from = { at: l.now, shown: l.total, lost: l.lost }
    if (this.bad < 0) { this.bad = 0; return false }
    this.bad = part >= LOST ? this.bad + 1 : 0
    return this.bad >= BAD
  }
}

/** Channels, films and episodes this device couldn't keep up with: they start in 720p */
export const tooMuch = rememberedIds('bcr.tooMuch')

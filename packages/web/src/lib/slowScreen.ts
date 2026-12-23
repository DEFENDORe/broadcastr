// Is this device too slow at drawing? Every time a list slides, the time between its frames says so. Plain sums,
// tested (packages/web/test/slowScreen.test.mjs); input/glide.ts tells it what it sees, lib/light.ts acts on it.

/** A frame that takes longer than this (ms), as a rule and not once, is a stutter: some 20 in a second */
const SLOW = 48
/** Slides shorter than this many frames say nothing */
const FRAMES = 5
/** So many of the last so many: one bad moment (a list arriving, an update) is no slow device */
const OF = 12
const BAD = 10

export class SlowScreen {
  private frames: number[] = []
  private slides: boolean[] = []

  frame (ms: number) { this.frames.push(ms) }

  /** The slide is over. True: this device is slow. */
  end (): boolean {
    const f = this.frames.sort((a, b) => a - b)
    this.frames = []
    if (f.length < FRAMES) return false
    // (the middle one: a single long frame while something is drawn anew is everybody's)
    this.slides.push(f[f.length >> 1] > SLOW)
    if (this.slides.length > OF) this.slides.shift()
    return this.slides.filter(Boolean).length >= BAD
  }
}

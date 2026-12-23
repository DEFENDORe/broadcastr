// The numbers that decide how driving the app with a controller feels: how long a press has to be
// held, how the stick becomes a direction, how far a list scrolls. Plain sums with no page to
// touch, so they can be tested (packages/web/test/feel.test.mjs) and tuned in one place.

/**
 * Holding a direction: a pause (so one press is one step), then steady steps that get quicker the
 * longer it is held. A press feels exact, and the far end of a long list is still only seconds away.
 */
export const HOLD_AFTER = 340
export function holdEvery (held: number): number {
  if (held < 900) return 125
  if (held < 1800) return 85
  return 50
}

/**
 * The left stick as one direction at a time. It has to be pushed well over to count and let nearly
 * back to stop (so it never flickers at the edge), and it keeps to the direction it is in unless
 * the other one is clearly meant: a thumb never pushes exactly straight.
 */
const STICK_ON = 0.55
const STICK_OFF = 0.35
export function stickDir (x: number, y: number, was: string | null): string | null {
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  if (Math.max(ax, ay) < (was ? STICK_OFF : STICK_ON)) return null
  const across = was === 'ArrowLeft' || was === 'ArrowRight'
  // Already going one way: the other has to be half as strong again to take over
  const sideways = was ? (across ? ay < ax * 1.5 : ax > ay * 1.5) : ax > ay
  return sideways ? (x < 0 ? 'ArrowLeft' : 'ArrowRight') : (y < 0 ? 'ArrowUp' : 'ArrowDown')
}

/**
 * The stick over time. A button is down or up; a stick travels, wobbles on the way back and springs
 * past the middle when it is let go of, and each of those can look like another push. So:
 *   - a direction starts, or takes over from another, only when pushed well over;
 *   - for a moment after it stops or turns round nothing new starts (the spring, not the thumb).
 * `moving`: it is off its rest, so what the device itself makes of the stick is not to be heard too.
 */
const STICK_CALM = 80
const STICK_REST = 0.15
export function stickReader () {
  let dir: string | null = null
  let ended = -Infinity
  return (x: number, y: number, now: number): { dir: string | null, moving: boolean } => {
    const far = Math.max(Math.abs(x), Math.abs(y))
    let next = stickDir(x, y, dir)
    // (easing off at an angle must not turn "down" into "right")
    if (dir && next && next !== dir && far < STICK_ON) next = null
    if (next !== dir) {
      if (dir) { ended = now; dir = null }
      if (next && now - ended >= STICK_CALM) dir = next
    }
    return { dir, moving: far > STICK_REST }
  }
}

/** A flick of the stick is down for longer than a press of a button: it has to be held longer to repeat */
export const STICK_HOLD_AFTER = 520

/** Time held counts by frames, none for more than this (ms): a page that stood still is not a button held down */
export const FRAME_COUNTS = 50

/** How far to scroll so an item at `at` (of `size`) is at least `share` of the view away from its edges */
export function shift (at: number, size: number, view: number, share: number): number {
  const room = Math.max(0, Math.min(view * share, (view - size) / 2))
  if (at < room) return at - room
  if (at + size > view - room) return Math.min(at + size - (view - room), at)
  return 0
}

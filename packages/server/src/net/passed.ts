// How much time has passed, by a clock that nobody can set. The computer's own clock is put right now and then: one
// that began an hour fast (another system on the same computer, a board that keeps no time while it is off) goes back
// by that hour, and whatever is told by how long ago it was, is an hour in the future. A provider's stream that had
// ended "in an hour" was still in use until then. So what is only ever compared with now goes by this one; what is
// shown, stored, or meant to happen at a time of day goes by Date.now().

/** The computer's clock may fall behind the steady one by this much (ms) before it counts as having been put back */
const SLACK = 2000

/** By how much it was put back so far, and what the two said last */
let back = 0
let clock = Date.now()
let steady = performance.now()

/**
 * Milliseconds since some moment or other: the computer's clock, without what it was put back. So the time a computer
 * slept counts, which the steady clock leaves out on Linux: what a provider refused before the night is old in the
 * morning. (Put forward looks the same as a sleep, and does no harm.)
 */
export function passed (): number {
  const now = Date.now(), at = performance.now()
  const behind = (at - steady) - (now - clock)
  if (behind > SLACK) back += behind
  clock = now
  steady = at
  return now + back
}

/** The same for a moment somebody noted by the computer's clock, a short while ago */
export const passedAt = (at: number) => passed() - (Date.now() - at)

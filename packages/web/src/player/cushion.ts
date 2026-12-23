// A channel shows its first picture as soon as it is there, not once there is something in hand against a breath of
// the network: a provider that sends no faster than it plays took most of a second over that, with the picture
// decoded and waiting. What is in hand is made up while it plays instead, by playing a little slower than live.
// Plain sums, tested (packages/web/test/cushion.test.mjs); controller.ts looks, and does it.

/** So much in hand is enough to go on with (seconds) */
const CUSHION = 1.5
/** So much is enough for a first picture that doesn't stop again at once */
const FIRST = 0.25
/** As slow as nobody notices, the sound being that much lower (the same as when two devices get in step) */
export const SLOWER = 0.95
/** It isn't made slower for longer than this (ms): what hasn't come by then won't */
const LONGEST = 40_000
/** Nor is a first picture waited for longer than this (ms) */
const PATIENCE = 3000

/**
 * May it begin, with so many seconds in hand, having waited so long? `careful`: all of the cushion first, as for a
 * weak device, which has enough to do at the start, and for two devices that keep in step, which use the speed.
 */
export const mayBegin = (inHand: number, waited: number, careful: boolean) =>
  inHand >= (careful ? CUSHION : FIRST) || waited >= PATIENCE

/** Is it still to play slower, this long after it began? */
export const stillFilling = (inHand: number, played: number, careful: boolean) =>
  !careful && inHand < CUSHION && played < LONGEST

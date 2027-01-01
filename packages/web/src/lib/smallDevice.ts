// Is this a small device, going by what it says of itself? Plain sums, tested (packages/web/test/smallDevice.test.mjs);
// lib/light.ts acts on it.

export interface Says {
  /** Gigabytes, as a browser says it: on https only, and never more than 8 */
  memory?: number
  cores?: number
  /** In the Android TV app: its memory in megabytes, where the app says so (after 0.4.0) */
  androidTv?: { memory?: number }
}

/** A TV box with less than this (MB) is small: one sold with 2 GB says some 1,900 */
const ROOMY = 2500

/**
 * A TV stick has four cores and, on a home server's plain http, says nothing of its memory, so it passed for any other
 * device. One in the Android TV app is small unless it says it has the memory: a stick is far more common there than a
 * box that is fast.
 */
export function isSmall ({ memory, cores, androidTv }: Says) {
  if (androidTv) return (androidTv.memory ?? 0) < ROOMY || (cores || 8) <= 2
  return (memory ?? 8) <= 1 || (cores || 8) <= 2
}

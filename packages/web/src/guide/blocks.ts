// A channel's row as blocks: its programmes, with the gaps between them filled.

import { MINUTE, HOUR, clamp } from '@broadcastr/core/lib/util'
import type { Programme } from '@broadcastr/core/types'

/** Keyboard step inside a long "No information" block */
export const FILLER_STEP = 30 * MINUTE

export interface Block {
  start: number
  stop: number
  p?: Programme // undefined = "No information" filler
}

export function buildBlocks (list: Programme[] | undefined, from: number, to: number, split: boolean): Block[] {
  const out: Block[] = []
  let cursor = from
  // One continuous "No information" block per gap (keyboard steps through it in half-hours),
  // or (setting) hour-aligned 2-hour pieces like a classic guide
  const filler = (a: number, b: number) => {
    if (!split) { if (b > a) out.push({ start: a, stop: b }); return }
    while (a < b) {
      const next = Math.min(b, Math.floor(a / (2 * HOUR)) * (2 * HOUR) + 2 * HOUR)
      out.push({ start: a, stop: next })
      a = next
    }
  }
  if (list) {
    for (const p of list) {
      if (p.stop <= from || p.start >= to) continue
      if (p.start > cursor) filler(cursor, p.start)
      out.push({ start: Math.max(p.start, cursor), stop: Math.min(p.stop, to), p })
      cursor = Math.min(p.stop, to)
    }
  }
  if (cursor < to) filler(cursor, to)
  return out
}

export const blockAt = (blocks: Block[], t: number) => {
  let lo = 0, hi = blocks.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].stop <= t) lo = mid + 1
    else if (blocks[mid].start > t) hi = mid - 1
    else return mid
  }
  return clamp(lo, 0, blocks.length - 1)
}

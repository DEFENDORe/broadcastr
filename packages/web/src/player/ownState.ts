// Where the app's own player is at this moment, between two of its words about it (four a second). Plain sums, tested.

export interface OwnState {
  stage: 'opening' | 'buffering' | 'ready' | 'ended'
  /** Seconds since where it was opened, and in hand from there, when it last said so (`heard`, ms) */
  time: number
  ahead: number
  heard: number
  running: boolean
  rate: number
}

/** It goes on by itself meanwhile, but never past what it has; nor for long, if nothing more is heard of it */
const LONGEST = 1000
export const whereNow = (s: OwnState, now: number) =>
  s.time + (s.running ? Math.max(0, Math.min(s.ahead, Math.min(LONGEST, now - s.heard) / 1000 * s.rate)) : 0)

export interface Box { x: number, y: number, w: number, h: number }

/** Where the picture itself is in the box it has: all of it, as large as fits, or pulled to fill it */
export function pictureIn (box: Box, size: { w: number, h: number }, stretch: boolean): Box {
  if (stretch || !size.w || !size.h) return box
  const by = Math.min(box.w / size.w, box.h / size.h)
  const w = size.w * by, h = size.h * by
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h }
}

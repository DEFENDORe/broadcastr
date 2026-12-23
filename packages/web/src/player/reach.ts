// How far the seek bar reaches, and what a place picked on it means.
//
// Live TV can be rewound as far as it has been kept on the server, which is since somebody tuned in. Where the
// provider keeps an archive, the bar goes back to the beginning of the programme, and what was not kept comes from
// there. It looks the same from both sides: the beginning on the left, live on the right.

import { canCatchup } from '@broadcastr/core/lib/catchup'
import type { Programme } from '@broadcastr/core/types'
import type { PlayItem, PlayerState } from './state'

/** This close to now (ms) live is meant: an archive goes by the minute, and hasn't got the last one yet */
export const NEARLY_NOW = 60_000
const MINUTE = 60_000

export interface Reach {
  min: number
  max: number
  at: number
  /** Counted in thousandths of a second rather than in seconds */
  ms: boolean
  /** Something that is on now: places are times of day, and the bar ends at live */
  clock: boolean
  /** What comes before this is not on the server */
  kept: number
}

export type Place = Pick<
  PlayerState,
  'item' | 'live' | 'timeshift' | 'position' | 'duration' | 'bufferStart' | 'liveEdge'
>

/** `programme`: what is being watched on a live channel, if its guide says. Null: nothing to look around in. */
export function reachOf (p: Place, programme: Programme | undefined, now: number): Reach | null {
  const { item } = p
  if (p.live) {
    const edge = (p.timeshift && p.liveEdge) || now
    const kept = (p.timeshift && p.bufferStart) || edge
    const back = item?.kind === 'live' && programme && programme.start < kept
      && canCatchup(item.channel, programme.start, now)
    if (!p.timeshift && !back) return null
    return {
      min: back ? programme.start : kept,
      max: edge,
      at: (p.timeshift && p.position) || edge,
      ms: true,
      clock: true,
      kept,
    }
  }
  if (p.timeshift) {
    return { min: p.bufferStart, max: p.liveEdge, at: p.position, ms: true, clock: false, kept: p.bufferStart }
  }
  if (!(p.duration > 0)) return null
  if (item?.kind === 'catchup' && item.programme.stop > now) {
    const { start } = item.programme
    return { min: start, max: now, at: start + p.position * 1000, ms: true, clock: true, kept: now }
  }
  return { min: 0, max: p.duration, at: p.position, ms: false, clock: false, kept: 0 }
}

/** An archive is asked for by the minute, counted from the beginning of the programme */
export const archiveFrom = (programme: Programme, at: number) =>
  programme.start + Math.max(0, Math.floor((at - programme.start) / MINUTE)) * MINUTE

/**
 * The same for a jump from `at` to `to`. The minute that is in may have begun before `at`: half a minute forward
 * must not go back, so then it is the next one.
 */
export function archiveJump (programme: Programme, at: number, to: number) {
  const from = archiveFrom(programme, to)
  return to > at && from <= at && from + MINUTE < programme.stop ? from + MINUTE : from
}

/** What a place on the bar means: something to play from the archive, or where the player goes (as it counts) */
export function placeOnBar (
  p: Place,
  programme: Programme | undefined,
  now: number,
  to: number
): { play: PlayItem } | { seek: number } {
  const { item } = p
  if (item?.kind === 'catchup') {
    return { seek: reachOf(p, programme, now)?.clock ? (to - item.programme.start) / 1000 : to }
  }
  const reach = reachOf(p, programme, now)
  if (!reach || !programme || item?.kind !== 'live' || to >= reach.kept || to < programme.start) return { seek: to }
  if (to > now - NEARLY_NOW) return { seek: reach.kept }
  return { play: { kind: 'catchup', channel: item.channel, programme, from: archiveFrom(programme, to) } }
}

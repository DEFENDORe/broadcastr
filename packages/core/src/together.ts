// Watching together: one device leads, and others show the same picture at the same moment.
//
// What the leader says (a beat: what it shows, and at which moment by the server's clock), the check of it, and
// the sums of keeping in step. Every device asks the server what time it is and so knows its clock; the leader
// says "this frame, at that time"; whoever follows works out which frame is due now, and how far off it is.
// It closes that distance by playing a little faster or slower, and by a jump when it is far off.

import { readItem, type RemoteItem } from './remote'

/** What the device that leads says of its player */
export interface Beat {
  /** What plays; nothing: it has stopped */
  item?: RemoteItem
  playing: boolean
  /** It isn't, but is about to: it waits for the film to come (after a start, or a skip) */
  loading?: boolean
  /** Where it is as its player counts (RemoteState.position): wall-clock ms when `timeshift`, else seconds */
  position: number
  timeshift: boolean
  /**
   * The same by a clock every device has for this very thing (seconds): the stream's own timestamps for a
   * channel or a recording, the film's for a film. The same frame has the same number everywhere. Not there
   * where a player can't read it.
   */
  exact?: number
  /** When that was so, by the server's clock (ms) */
  at: number
  /**
   * Its player takes badly to being steered (an iPhone's: a change of speed is heard, a jump takes a second).
   * Such a device is not made to keep time with another: it plays as it plays and says where it is, and the
   * other one, which can, keeps time with it. So a beat also goes the other way, from the one that follows.
   */
  stiff?: boolean
  /** …and it has only just begun: the other one may come a long way to meet it */
  joining?: boolean
}

/**
 * An iPhone plays a channel from a playlist, and can't read the stream's timestamps. So the playlist dates each
 * segment with them (EXT-X-PROGRAM-DATE-TIME), counted in ms from this day, and the phone reads the date back.
 */
export const STREAM_EPOCH = Date.UTC(2001, 0, 1)

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)

/** Null: not what a leader says */
export function readBeat (x: unknown): Beat | null {
  const o = x && typeof x === 'object' ? x as Record<string, unknown> : {}
  const position = num(o.position)
  const at = num(o.at)
  if (position === undefined || at === undefined || position < 0 || at <= 0) return null
  const beat: Beat = { playing: o.playing === true, position, timeshift: o.timeshift === true, at }
  const item = readItem(o.item)
  if (item) beat.item = item
  const exact = num(o.exact)
  if (exact !== undefined) beat.exact = exact
  if (o.loading === true) beat.loading = true
  if (o.stiff === true) beat.stiff = true
  if (o.joining === true) beat.joining = true
  return beat
}

/**
 * Said before what was heard already? On a bad network one word overtakes another, and an old "playing" undid a
 * pause. (Much earlier is no overtaking: that device's clock was put right.)
 */
export const overtaken = (b: Beat, last: Beat | null | undefined) => !!last && b.at < last.at && last.at - b.at < 10_000

/** Are these the same thing to play? (A programme from the archive: the same programme of the same channel) */
export const sameItem = (a: RemoteItem | undefined, b: RemoteItem | undefined) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id && (a.kind !== 'catchup' || a.start === b.start)

// ---------------------------------------------------------------- The server's clock

/** One question about its clock: asked at `sent`, answered at `back` (this device's clock, ms), and it said `server` */
export interface ClockSample { sent: number, back: number, server: number }

/**
 * How far the server's clock is ahead of this device's (ms), and how sure that is (`within`, ms). The answer
 * that came back quickest says it best: what it took on the way is the most it can be wrong by.
 */
export function clockOffset (samples: ClockSample[]): { offset: number, within: number } | null {
  let best: ClockSample | null = null
  for (const s of samples) {
    if (s.back < s.sent) continue
    if (!best || s.back - s.sent < best.back - best.sent) best = s
  }
  return best && { offset: best.server - (best.sent + best.back) / 2, within: (best.back - best.sent) / 2 }
}

// ---------------------------------------------------------------- Keeping in step

/**
 * How the two count the thing. One device may have a recording in thousandths of a second and its file's own clock,
 * and the other (an iPhone) in seconds from its beginning: then where they are can be compared, but not the clocks.
 */
export function comparable (b: Pick<Beat, 'item' | 'timeshift'>, timeshift: boolean) {
  const alike = b.timeshift === timeshift
  const recording = b.item?.kind === 'recording'
  return { places: alike || recording, clocks: alike || !recording }
}

/** A place picked on this device (`timeshift`: how it counts), as the device that leads counts it */
export function asTheyCount (to: number, b: Pick<Beat, 'item' | 'timeshift'> | null, timeshift: boolean): number {
  if (b?.item?.kind !== 'recording' || b.timeshift === timeshift) return to
  return timeshift ? to / 1000 : to * 1000
}

/** Where the leader is by now (seconds on the exact clock, or its own count), `now` by the server's clock */
export function dueNow (b: Beat, now: number, exact: boolean): number {
  const gone = b.playing ? (now - b.at) / 1000 : 0
  if (exact) return (b.exact ?? 0) + gone
  return b.position / (b.timeshift ? 1000 : 1) + gone
}

/** Further off than this (s) is jumped, not played off: by the exact clock, and by a player's own count */
const JUMP_EXACT = 0.35
const JUMP_ROUGH = 3
/** Closer than this (s) is in step, and left alone; more where the measuring itself wavers, up to `LOOSEST` */
const CLOSE = 0.02
const LOOSEST = 0.12
/** How many measurements a judgement is made from: over a second of them; fewer when there is a hurry */
const ENOUGH = 6
export const ENOUGH_SOON = 4
/** In a hurry: a jump for less than otherwise (s), and what is left played off this much faster or slower */
export const JUMP_SOON = 0.25
const BY_SOON = 0.08

/**
 * What a run of measurements says: how far off it is (the middle one), and how much they waver (without the
 * two that stick out). Null: too few to say. One look is not to be trusted, least of all on a phone, where the
 * video's time comes in steps: acting on each made the speed change five times a second, which is heard.
 */
export function settled (errs: number[], enough = ENOUGH): { off: number, wavers: number } | null {
  if (errs.length < enough) return null
  const sorted = [...errs].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const off = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return { off, wavers: sorted[sorted.length - 2] - sorted[1] }
}

/** How close counts as in step, with measurements that waver this much */
export const closeEnough = (wavers: number) => Math.min(LOOSEST, CLOSE + Math.max(0, wavers))

/**
 * What to do about being `off` seconds ahead (+) or behind (−) of the other device. A jump when it is far; else
 * one change of speed, held for as long as it takes (`for`, ms), and then back to 1: two changes, not one with
 * every look. A player's own count is only good for jumps: what is left after one is as close as it gets.
 *
 * The speeds are small on purpose. A picture played 8% fast drops a frame in every twelve, which on a game looks
 * like stutter; at 2% hardly any go, and it takes a few seconds longer, which nobody sees. `jumpOver`: for a
 * device that others are looking at while it makes way for a phone: it jumps only when there is no other way.
 *
 * `soon`: it has only just begun, or somebody skipped. Nobody minds how the picture looks for those seconds,
 * only how many they are: so 8% (and whoever asks passes `JUMP_SOON`, while its jumps land). Played off gently,
 * half a second left over took ten.
 */
export function steer (
  off: number,
  exact: boolean,
  wavers: number,
  jumpOver = JUMP_EXACT,
  soon = false
): { jump: true } | { rate: number, for: number } {
  const far = Math.abs(off)
  if (far > (exact ? jumpOver : JUMP_ROUGH)) return { jump: true }
  if (!exact || far < closeEnough(wavers)) return { rate: 1, for: 0 }
  const by = soon ? BY_SOON : far > 0.15 ? 0.05 : 0.02
  return { rate: 1 - Math.sign(off) * by, for: Math.round((far / by) * 1000) }
}

/**
 * A film being repackaged is only as long as what has come of it: to go anywhere else it is asked for again, which
 * takes seconds and at some providers a connection. Not worth it for a little: ahead of the other device it stands
 * still until that is there, behind it it plays faster. (`seconds`: how far it would jump; + forward)
 */
export const worthAsking = (seconds: number) => seconds > 1.5 || seconds < -6

/** …to begin with (s) */
export const OPENING = 2.5

/**
 * A film asked for again takes this long to begin (s), as learned from how far behind the last one began (`left`,
 * s; + ahead): the next one is asked for from that much further on. Early is better than late: it then waits, and
 * starts at the right moment. So a little is added.
 */
export const openingTakes = (was: number, left: number) => Math.max(0, Math.min(15, was - left + (left < 0 ? 0.5 : 0)))

/**
 * A jump takes a player a moment, and it comes out that much behind. What was left after the last jump (`left`,
 * s) says how much: the next one aims that much further (`lead`). Never back, and never wildly.
 */
export const leadAfter = (lead: number, left: number) =>
  Math.abs(left) > 3 ? lead : Math.max(0, Math.min(3, lead - left * 0.8))

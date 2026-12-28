// A time of day a series rule is for ("the eight o'clock news"), on the clock of whoever made the rule: the server's
// own is often another one, as in a container, and summer time moves both.

import type { SeriesRule } from '@broadcastr/core/types'

type Around = NonNullable<SeriesRule['around']>

const DAY_MINUTES = 24 * 60
/** A programme counts when it begins this near to the time (minutes): guides move things about a little */
const NEAR = 60

const clocks = new Map<string, Intl.DateTimeFormat | null>()
/** The clock of a place, or null for a place there isn't */
function clockOf (zone: string) {
  let clock = clocks.get(zone)
  if (clock === undefined) {
    try {
      clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    } catch { clock = null }
    // (a zone is what somebody sent: not a list that grows for ever)
    if (clocks.size > 50) clocks.clear()
    clocks.set(zone, clock)
  }
  return clock
}

/** What was sent as a time of day, if it is one */
export function aroundAsked (x: unknown): Around | undefined {
  const { at, zone } = (x ?? {}) as { at?: unknown, zone?: unknown }
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at >= DAY_MINUTES) return undefined
  return typeof zone === 'string' && zone.length < 60 && clockOf(zone) ? { at, zone } : undefined
}

/** Does this begin within an hour of that time of day? */
export function isAround ({ at, zone }: Around, start: number) {
  const [hours, minutes] = (clockOf(zone)?.format(start) ?? '').split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return true
  const off = Math.abs(hours * 60 + minutes - at)
  return Math.min(off, DAY_MINUTES - off) <= NEAR
}

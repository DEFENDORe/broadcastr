// Which recordings can't both be made: a provider allows so many channels at once. Plain sums with
// nothing to look up, so they can be tested by themselves (server/test/clashes.test.mjs).

export interface Booking {
  id: string
  channelId: string
  start: number
  stop: number
}

/** What a programme is booked under: the same one is never booked twice */
export const scheduleId = (channelId: string, start: number, kind: string) => `${kind}:${channelId}:${start}`

/** Guides are rarely exact: programmes that overlap by no more than this follow one another (ms) */
const SLACK = 60_000

/**
 * The other bookings that stand in the way of this one, when a provider allows `limit` channels at
 * once (0: no limit). All of them are on that provider. Two bookings on one channel share a stream.
 * The extra minutes before and after don't count: those give way (Scheduler.makesRoom).
 */
export function clashesWith (want: Booking, others: Booking[], limit: number): Booking[] {
  if (!limit) return []
  const near = others.filter((o) => o.id !== want.id && o.start < want.stop - SLACK && o.stop > want.start + SLACK)
  const found = new Set<Booking>()
  // It is busiest at a moment when one of them starts
  for (const at of [want.start, ...near.map((o) => o.start).filter((t) => t > want.start)]) {
    const on = near.filter((o) => o.start <= at + SLACK && o.stop > at + SLACK)
    const channels = new Set(on.map((o) => o.channelId))
    if (channels.has(want.channelId) || channels.size < limit) continue
    for (const o of on) found.add(o)
  }
  return [...found].sort((a, b) => a.start - b.start)
}

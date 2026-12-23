// Hiding scores: all of them, or only those of a day. A day stays hidden once it is over, so a game missed last
// night can still be watched without knowing how it ended, while the new day's scores show.

import type { Game } from '@broadcastr/core/sports/espn'
import { REPLAY_DAYS } from '@broadcastr/core/sports/replay'

interface Hiding { spoilerFree: boolean, spoilerDays: string[] }

/** The day a moment is on, here: "2026-12-18" */
export const dayOf = (t: number) => {
  const d = new Date(t)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

/** Is this game's score hidden? A game that is on counts for today, also when it began before midnight. */
export const isHidden = (g: Pick<Game, 'start' | 'state'>, s: Hiding, now = Date.now()) =>
  s.spoilerFree || s.spoilerDays.includes(dayOf(g.start))
  || (g.state === 'in' && s.spoilerDays.includes(dayOf(now)))

/** What is hidden, for a page that shows this day */
export const hidingOf = (s: Hiding, day: string): 'all' | 'day' | 'none' =>
  s.spoilerFree ? 'all' : s.spoilerDays.includes(day) ? 'day' : 'none'

/** The days before today that have games to watch, yesterday first */
export const daysBefore = (now = Date.now()) => Array.from({ length: REPLAY_DAYS }, (_, i) => {
  const d = new Date(now)
  d.setDate(d.getDate() - 1 - i)
  return dayOf(d.getTime())
})

/** The settings once something else is chosen for some days. Days that no page shows any more are forgotten. */
export function hide (s: Hiding, what: 'all' | 'day' | 'none', which: string[], now = Date.now()): Hiding {
  const first = daysBefore(now)[REPLAY_DAYS - 1]
  const days = s.spoilerDays.filter((d) => !which.includes(d) && d >= first)
  // (with everything hidden, a day chosen before is kept for when it isn't any more)
  days.push(...which.filter((d) => what === 'day' || (what === 'all' && s.spoilerDays.includes(d))))
  return { spoilerFree: what === 'all', spoilerDays: days.sort() }
}

/** How far a game is. Hidden, not even that it went to overtime: "Final/OT", "FT-Pens" */
export const statusOf = (g: Pick<Game, 'state' | 'detail'>, hidden: boolean) =>
  !hidden ? g.detail
    : g.state === 'in' ? 'In progress'
    : g.detail.replace(/^(final|ft|aet|pens?)\b.*$/i, 'Final')

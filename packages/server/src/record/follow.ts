// Keeps what is booked on its programme. Guides change: a match runs late, a film is put an hour back. A booking
// is for the programme, not for the time it happened to have, so after every guide import each one is looked up
// again and goes to where its programme is now.

import type { Programme, Schedule } from '@broadcastr/core/types'
import { HOUR } from '@broadcastr/core/lib/util'
import { normTitle } from './titles'

/** The same episode is looked for this far from where it was… */
const EPISODE_WITHIN = 12 * HOUR
/** …and a programme that has no more than a title this far: further away it is the next day's */
const TITLE_WITHIN = 3 * HOUR

type Booked = Pick<Schedule, 'title' | 'sub' | 'start' | 'stop' | 'ruleId'>
type Listed = Pick<Programme, 'title' | 'sub' | 'ep' | 'start' | 'stop'>

/** What the guide calls this episode (a number, a title), as it is compared */
const namesOf = (p: Listed) => [p.ep, p.sub].filter(Boolean).map((x) => x!.toLowerCase())

/**
 * Where the booked programme is in `guide` (its channel's programmes) now. 'gone': the guide knows what is on at
 * that time, and it isn't this, nor is this anywhere near. Undefined: the guide says nothing about it.
 */
export function findAgain (s: Booked, guide: Listed[], now: number): Listed | 'gone' | undefined {
  const want = normTitle(s.title)
  const same = guide.filter((p) => p.stop > now && p.title && (normTitle(p.title) === want))
  const far = (p: Listed) => Math.abs(p.start - s.start)
  const nearest = (list: Listed[]) => [...list].sort((a, b) => far(a) - far(b))[0]
  const sub = s.sub?.toLowerCase()
  const exact = same.find((p) => p.start === s.start)
  // (without a name for the episode on both sides, the title is all there is to go by)
  if (exact && (!sub || !namesOf(exact).length || namesOf(exact).includes(sub))) return exact
  const episode = sub ? nearest(same.filter((p) => namesOf(p).includes(sub) && far(p) <= EPISODE_WITHIN)) : undefined
  // (at the same time under another name: the guide has put its name right)
  const found = episode ?? exact ?? nearest(same.filter((p) => far(p) <= TITLE_WITHIN &&
    (!sub || !namesOf(p).length || (p.start < s.stop && p.stop > s.start))))
  if (found) return found
  return guide.some((p) => p.start <= s.start && p.stop > s.start) ? 'gone' : undefined
}

/** What to call the episode from now on: as before, unless the guide calls it something else now */
export function subOf (s: Booked, p: Listed): string | undefined {
  const names = namesOf(p)
  if (!names.length || (s.sub && names.includes(s.sub.toLowerCase()))) return s.sub
  // (a rule tells episodes apart by their number first: SeriesRules.apply)
  return s.ruleId ? p.ep ?? p.sub : p.sub ?? p.ep
}

/** How far around a booking the guide has to be read for `findAgain` */
export const LOOK_WITHIN = EPISODE_WITHIN

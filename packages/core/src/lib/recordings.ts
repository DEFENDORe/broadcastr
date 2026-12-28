// How far somebody has got with a recording (whether there is something to go on with, whether it was seen), and
// which recordings are of one show, and what comes after one of them.

import type { Progress, Recording } from '../types'
import { isFinished } from './episodes'

type Place = Pick<Progress, 'position' | 'duration'>

/** Worth going on with, and not only begun or at its very end (the same for a film: the play plan's `resume`) */
export const canResume = (p: Place | undefined): p is Place =>
  !!p && p.position > 10 && p.position < p.duration - 30

/**
 * Seen: to its end, or to the end of the programme in it, as what comes after that is the extra minutes somebody
 * asked for. One that is still being made isn't: more of it is to come.
 */
export function isRecordingSeen (
  r: Pick<Recording, 'status' | 'started' | 'programmeStop'>, p: Place | undefined
): boolean {
  if (!p || r.status === 'recording') return false
  const over = r.programmeStop ? (r.programmeStop - r.started) / 1000 : 0
  return isFinished(p) || (over > 1200 && p.position >= over - 120)
}

/** When what is in it was on */
const shownAt = (r: Recording) => r.programmeStart ?? r.started
/** What it is a recording of. (With nothing in the title that could be compared, only of itself.) */
const showOf = (r: Recording) => r.title.trim().toLowerCase() || r.id
/** One showing: the server started again makes several files of it */
const showingOf = (r: Recording) => r.scheduleId ?? r.id

export interface Show<R> {
  key: string
  title: string
  /** As they were in the list */
  recs: R[]
  /** Showings not seen yet */
  unseen: number
  /** Showings in all */
  count: number
  /** What Play on the show plays: the one somebody is in the middle of, else the oldest not seen, else the newest */
  next: R
}

/** The recordings by show, each show where its first one is in the list. One that is alone is a show of one. */
export function byShow<R extends Recording> (recs: R[]): Show<R>[] {
  const shows = new Map<string, R[]>()
  for (const r of recs) {
    const have = shows.get(showOf(r))
    if (have) have.push(r); else shows.set(showOf(r), [r])
  }
  return [...shows].map(([key, list]) => {
    const left = list.filter((r) => r.status !== 'failed' && !isRecordingSeen(r, r.progress))
      .sort((a, b) => shownAt(a) - shownAt(b) || a.started - b.started)
    return {
      key,
      title: list[0].title,
      recs: list,
      unseen: new Set(left.map(showingOf)).size,
      count: new Set(list.map(showingOf)).size,
      next: left.find((r) => canResume(r.progress)) ?? left[0] ?? list[0],
    }
  })
}

/** The next recording of the same show after this one that wasn't seen yet */
export function nextRecording<R extends Recording> (recs: R[], after: Recording): R | undefined {
  const later = (r: R) => shownAt(r) - shownAt(after) || r.started - after.started
  return recs
    .filter((r) => r.id !== after.id && r.status === 'done' && showOf(r) === showOf(after) && later(r) > 0
      && !isRecordingSeen(r, r.progress))
    .sort((a, b) => later(a) - later(b))[0]
}

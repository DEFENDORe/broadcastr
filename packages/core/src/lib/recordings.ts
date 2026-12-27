// How far somebody has got with a recording: whether there is something to go on with, and whether it was seen.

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

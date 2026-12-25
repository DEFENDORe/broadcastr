// The channels somebody usually has on at about this time of day: what Home offers first of all, as a TV that
// knows its owner would. Worked out from what was watched, and nothing else.

/** This long either side of the time it is counts as "about now" (minutes) */
const ABOUT = 90
/** Less than this watched at about this time, over all those days, is no habit (seconds) */
const A_HABIT = 20 * 60
/** The same day of the week counts for more: the Saturday game, the Sunday film */
const SAME_DAY = 2

export interface Watched { id: string, started: number, seconds: number }

/** Minutes apart on the clock face, whichever way round is shorter */
const clockApart = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1440
  return Math.min(d, 1440 - d)
}
const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes()

/** Their ids, the one most watched at about this time first. Times are the clock's where this runs. */
export function usualAt (plays: readonly Watched[], now: number, most = 12): string[] {
  const at = new Date(now)
  const score = new Map<string, number>()
  for (const p of plays) {
    if (p.seconds <= 0) continue
    const began = new Date(p.started)
    // (a long sitting counts for the hours it went on through, not only for the one it began in)
    const middle = new Date(p.started + Math.min(p.seconds, 4 * 3600) * 500)
    if (clockApart(minuteOfDay(began), minuteOfDay(at)) > ABOUT
      && clockApart(minuteOfDay(middle), minuteOfDay(at)) > ABOUT) continue
    const weight = began.getDay() === at.getDay() ? SAME_DAY : 1
    score.set(p.id, (score.get(p.id) ?? 0) + p.seconds * weight)
  }
  return [...score].filter(([, s]) => s >= A_HABIT).sort((a, b) => b[1] - a[1]).slice(0, most).map(([id]) => id)
}

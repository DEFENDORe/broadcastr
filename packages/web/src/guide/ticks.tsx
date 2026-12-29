// The guide's time bar: a label every half hour, and a faint line down the guide at midnight.

import { MINUTE, fmtTime } from '@broadcastr/core/lib/util'

const STEP = 30 * MINUTE

/** What is drawn from `from` to `to`; `now` says how far this clock is from everybody else's */
export function timeLabels (from: number, to: number, now: number, xOf: (t: number) => number) {
  const labels = []
  /** Midnights on screen: a day chip in the time bar and a faint line down the guide */
  const dayLines = []
  // (by the clock on the wall, which in some countries is half an hour or a quarter off everybody else's)
  const zone = new Date(now).getTimezoneOffset() * MINUTE
  const first = Math.floor((from - zone) / STEP) * STEP + zone
  for (let t = first; t < to; t += STEP) {
    const d = new Date(t)
    const midnight = d.getHours() === 0 && d.getMinutes() === 0
    labels.push(
      <div
        key={t}
        className={'g-tick' + (d.getMinutes() === 0 ? ' hour' : '') + (midnight ? ' midnight' : '')}
        style={{ left: xOf(t) }}
      >
        {midnight && <span className="g-day-chip">{d.toLocaleDateString([], { weekday: 'short' })} {d.getDate()}</span>}
        {fmtTime(t)}
      </div>,
    )
    if (midnight) dayLines.push(<div key={'d' + t} className="g-day-line" style={{ left: xOf(t) }} />)
  }
  return { labels, dayLines }
}

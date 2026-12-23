// A small line / area chart over time, for Activity → Server.
//
// One y-scale per chart (a percentage, or a rate that scales to its own peak), thin 2px lines, a
// soft fill under the first series, recessive grid lines, and a crosshair with a tooltip that
// reads every series at the time under the pointer.

import { useId, useMemo, useRef, useState } from 'react'
import { useElementSize } from '../lib/hooks'

export interface Series {
  name: string
  /** A CSS colour (use the --viz-* variables) */
  color: string
  values: (number | undefined)[]
  /** Filled area under the line (the first, "whole" series) */
  area?: boolean
  dashed?: boolean
}

interface Props {
  times: number[]
  series: Series[]
  /** Fixed top of the scale (100 for percentages); otherwise it fits the data */
  max?: number
  /** How a value reads, for the tooltip and the scale */
  format: (v: number) => string
  /** The span shown, in ms (ends at the newest sample) */
  span: number
  height?: number
  label: string
}

const PAD = { top: 8, right: 8, bottom: 20, left: 0 }
/** About half the width of a time written under the chart ("11:12 AM") */
const TICK_HALF = 26

export function TimeChart ({ times, series, max, format, span, height = 150, label }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(box)
  const [hover, setHover] = useState<number | null>(null)
  const clip = useId()
  const end = times.length ? times[times.length - 1] : Date.now()
  const start = end - span
  const w = Math.max(10, width), h = height
  const iw = w - PAD.left - PAD.right, ih = h - PAD.top - PAD.bottom

  const top = useMemo(() => {
    if (max !== undefined) return max
    let m = 0
    series.forEach((s) => s.values.forEach((v, i) => { if (v !== undefined && times[i] >= start && v > m) m = v }))
    return niceCeil(m || 1)
  }, [series, times, max, start])

  const x = (t: number) => PAD.left + ((t - start) / span) * iw
  const y = (v: number) => PAD.top + ih - (Math.min(v, top) / top) * ih

  // The lines start with the last sample from just before the span, so they come in from the left
  // edge instead of starting a little way in. That sample sits left of the plot: the lines are
  // cut off at the plot's edges (the `clip` rectangle below) so it never shows outside the card.
  // A gap of more than three expected steps (the server was asleep, or nobody was looking) breaks the line
  const paths = series.map((s) => {
    let d = ''
    let area = ''
    let runStart: number | null = null
    let prevT = 0
    const close = (lastX: number) => {
      if (runStart !== null && s.area) {
        area += `L${lastX.toFixed(1)},${(PAD.top + ih).toFixed(1)}L${runStart.toFixed(1)},${(PAD.top + ih).toFixed(1)}Z`
      }
    }
    let lastX = 0
    times.forEach((t, i) => {
      const v = s.values[i]
      if (t < start - 30_000 || v === undefined) { if (runStart !== null) { close(lastX); runStart = null } return }
      const px = x(t), py = y(v)
      const gap = prevT && t - prevT > 25_000
      if (runStart === null || gap) {
        if (runStart !== null) close(lastX)
        d += `M${px.toFixed(1)},${py.toFixed(1)}`
        if (s.area) area += `M${px.toFixed(1)},${py.toFixed(1)}`
        runStart = px
      } else {
        d += `L${px.toFixed(1)},${py.toFixed(1)}`
        if (s.area) area += `L${px.toFixed(1)},${py.toFixed(1)}`
      }
      lastX = px
      prevT = t
    })
    close(lastX)
    return { d, area }
  })

  // time ticks: every minute (5 min span) or every 5 minutes (longer)
  const step = span <= 6 * 60_000 ? 60_000 : 5 * 60_000
  const ticks: number[] = []
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t)

  const onMove = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect()
    if (!r || !times.length) return
    const t = start + ((e.clientX - r.left - PAD.left) / iw) * span
    let best = -1, bd = Infinity
    times.forEach((tt, i) => { if (tt >= start) { const dd = Math.abs(tt - t); if (dd < bd) { bd = dd; best = i } } })
    setHover(best >= 0 ? best : null)
  }

  const hx = hover !== null ? x(times[hover]) : 0
  return (
    <div
      className="tchart"
      ref={box}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={label}
    >
      {width > 0 && (
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <line key={f} className="tchart-grid" x1={PAD.left} x2={w - PAD.right} y1={y(top * f)} y2={y(top * f)} />
          ))}
          <line className="tchart-base" x1={PAD.left} x2={w - PAD.right} y1={PAD.top + ih} y2={PAD.top + ih} />
          <text className="tchart-ytick" x={w - PAD.right} y={y(top) - 3} textAnchor="end">{format(top)}</text>
          {ticks.map((t) => {
            // A time right at either end is written inwards, not centred half outside the chart
            const tx = x(t)
            const anchor = tx < TICK_HALF ? 'start' : tx > w - TICK_HALF ? 'end' : 'middle'
            const text = new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            return (
              <text key={t} className="tchart-xtick" x={Math.min(Math.max(tx, 0), w)} y={h - 5} textAnchor={anchor}>
                {text}
              </text>
            )
          })}
          <clipPath id={clip}><rect x={PAD.left} y={PAD.top - 2} width={Math.max(0, iw)} height={ih + 4} /></clipPath>
          <g clipPath={`url(#${clip})`}>
            {paths.map((p, i) =>
              series[i].area && p.area
                ? <path key={'a' + i} d={p.area} fill={series[i].color} className="tchart-area" />
                : null)}
            {paths.map((p, i) => (
              <path
                key={'l' + i}
                d={p.d}
                fill="none"
                stroke={series[i].color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={series[i].dashed ? '4 4' : undefined}
              />
            ))}
          </g>
          {hover !== null && <>
            <line className="tchart-cross" x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + ih} />
            {series.map((s, i) => {
              const v = s.values[hover]
              return v === undefined
                ? null
                : <circle key={i} cx={hx} cy={y(v)} r={4} fill={s.color} className="tchart-dot" />
            })}
          </>}
        </svg>
      )}
      {hover !== null && (
        <div className="tchart-tip" style={{ left: Math.min(Math.max(hx, 70), w - 70) }}>
          <div className="tchart-tip-t">
            {new Date(times[hover]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
          </div>
          {series.map((s) => s.values[hover] === undefined ? null : (
            <div key={s.name} className="tchart-tip-row">
              <span className="tchart-key" style={{ background: s.color }} />
              {s.name}
              <b>{format(s.values[hover]!)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** A tiny line with no axes, for the summary cards */
export function Sparkline ({ values, color, max, height = 34 }: {
  values: (number | undefined)[]
  color: string
  max?: number
  height?: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(box)
  const vals = values.slice(-90)
  const top = max ?? niceCeil(Math.max(1, ...vals.map((v) => v ?? 0)))
  const w = Math.max(10, width)
  let d = ''
  vals.forEach((v, i) => {
    if (v === undefined) return
    const px = (i / Math.max(1, vals.length - 1)) * w
    const py = 2 + (height - 4) * (1 - Math.min(v, top) / top)
    d += `${d ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`
  })
  return (
    <div className="spark" ref={box} aria-hidden>
      {width > 0 && d && (
        <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`}>
          <path d={`${d}L${w},${height}L0,${height}Z`} fill={color} className="spark-area" />
          <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
    </div>
  )
}

/** 1, 2, 2.5 or 5 times a power of ten, at or above n */
function niceCeil (n: number) {
  const p = 10 ** Math.floor(Math.log10(n))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= n) return m * p
  return 10 * p
}

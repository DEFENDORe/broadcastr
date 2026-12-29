// The bar a place is picked on, with its preview pictures. How far it reaches is in reach.ts.

import { useState, useRef } from 'react'
import { clamp, fmtTime, fmtDuration } from '@broadcastr/core/lib/util'
import type { Programme } from '@broadcastr/core/types'
import { useNow } from '../lib/hooks'
import { useStore } from '../lib/store'
import { playerTurned } from '../ui/PhoneOrientation'
import { seekOnBar } from './bar'
import { player } from './controller'
import { NEARLY_NOW, reachOf } from './reach'
import { playerStore } from './state'
import { useStill } from './stills'

/** `programme`: what is being watched on a live channel */
export function Timeline ({ programme }: { programme?: Programme }) {
  const s = useStore(playerStore, (p) => ({
    item: p.item,
    live: p.live,
    timeshift: p.timeshift,
    atLive: p.atLive,
    position: p.position,
    duration: p.duration,
    bufferStart: p.bufferStart,
    liveEdge: p.liveEdge,
    stills: p.stills,
    stillsOfSeen: p.stillsOfSeen,
  }))
  const [drag, setDrag] = useState<number | null>(null)
  const [hover, setHover] = useState<{ x: number, v: number } | null>(null)
  const track = useRef<HTMLDivElement>(null)
  const now = useNow(5000)
  const { min, max, at, ms, clock, kept } = reachOf(s, programme, now)
    ?? { min: 0, max: 0, at: 0, ms: false, clock: false, kept: 0 }
  const value = drag ?? clamp(at, min, max)
  const label = (v: number) => clock ? fmtTime(v) : fmtDuration(ms ? v / 1000 : v)
  /** Live, further back than what was kept here */
  const archive = s.live && min < kept
  const spot = (v: number) => archive && v < min + NEARLY_NOW ? `From the start · ${fmtTime(min)}` : label(v)
  // Live is the end of the bar, though a few seconds are always in hand: on a channel only just started those
  // would be most of it
  const pct = s.live && s.atLive && drag === null ? 100 : max > min ? ((value - min) / (max - min)) * 100 : 0
  // The browser says "changed" once more after letting go. By then the bar may have another range (back to live
  // from the archive), and it would take that for a new drag nobody lets go of
  const letGo = useRef(-Infinity)
  const commit = () => {
    held.current = 0
    if (drag === null) return
    letGo.current = performance.now()
    seekOnBar(drag)
    setDrag(null)
  }
  // Keyboard and controller: each press moves 10 seconds, growing to 30 s and then a minute while
  // the key is held; the jump happens when it is let go, so you can see where you'll land first
  const held = useRef(0)
  const onKey = (e: React.KeyboardEvent) => {
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!dir) { if (e.key === 'Enter') { commit(); e.preventDefault() } return }
    e.preventDefault()
    e.stopPropagation()
    held.current++
    const secs = held.current > 24 ? 60 : held.current > 8 ? 30 : 10
    setDrag(clamp((drag ?? value) + dir * secs * (ms ? 1000 : 1), min, max))
  }
  const looking = drag ?? hover?.v ?? null
  // (none of what the server kept before live, nor of the parts of a provider's film that haven't played here)
  const place = looking === null || looking < kept ? null : looking / (ms ? 1000 : 1)
  const still = useStill(s.stills, place !== null && s.stillsOfSeen && !player.recovery.seen.has(place) ? null : place)
  const onMove = (e: React.PointerEvent) => {
    const r = track.current?.getBoundingClientRect()
    if (!r || max <= min) return
    // The full-screen player on an upright phone is drawn turned on its side: along the bar is down the screen
    const f = playerTurned() && track.current?.closest('.player-frame.full')
      ? clamp((e.clientY - r.top) / r.height, 0, 1)
      : clamp((e.clientX - r.left) / r.width, 0, 1)
    setHover({ x: f * 100, v: min + f * (max - min) })
  }
  return (
    <div className="ptl">
      <span className="ptl-label hide-xs">{label(value)}</span>
      <div className="ptl-track" ref={track} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <div className="ptl-rail" />
        {hover && <div className="ptl-hover" style={{ width: hover.x + '%' }} />}
        <div className="ptl-fill" style={{ width: pct + '%' }} />
        <div className="ptl-knob" style={{ left: pct + '%' }} />
        <input
          type="range"
          min={min}
          max={max || 1}
          step={ms ? 1000 : 1}
          value={value}
          aria-label="Seek"
          aria-valuetext={spot(value)}
          onPointerDown={() => { letGo.current = -Infinity }}
          onChange={(e) => { if (performance.now() - letGo.current > 150) setDrag(Number(e.target.value)) }}
          onKeyDown={onKey}
          onPointerUp={commit} onKeyUp={commit} onBlur={commit}
        />
        {looking !== null && (
          <div
            className={'ptl-bubble' + (still ? ' with-still' : archive ? ' with-words' : '')}
            style={{ ['--at' as string]: (drag !== null ? pct : hover!.x) + '%' }}
          >
            {still && <img className="still" src={still} alt="" />}
            <span>{spot(looking)}</span>
          </div>
        )}
      </div>
      <span className="ptl-label">
        {clock ? 'Live' : `−${fmtDuration(Math.max(0, (max - value) / (ms ? 1000 : 1)))}`}
      </span>
    </div>
  )
}

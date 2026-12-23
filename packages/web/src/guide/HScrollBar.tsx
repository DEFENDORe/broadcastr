// The guide's scrollbar for time, for a mouse: a thin bar along the bottom of what is in view. The time
// scroller's own would sit below the last channel, hundreds of rows down, which is why that one is hidden. It only
// moves the time scroller, the way the wheel over the time bar does: nothing else about the guide changes, and
// where a finger scrolls (or a controller moves) it isn't there at all.

import { useEffect, useRef, type RefObject } from 'react'

/** The shortest the thumb gets: a week of guide is fifty screens wide */
const MIN_THUMB = 44

export function HScrollBar ({ scroller, left, width, onUse }: {
  /** The box that scrolls through time */
  scroller: RefObject<HTMLDivElement | null>
  /** The channels' column, which the bar leaves free */
  left: number
  /** How wide what it scrolls is: the thumb is measured again when that changes */
  width: number
  /** Somebody took hold of it */
  onUse: () => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLDivElement>(null)
  // How far the time scroller can go, and how far the thumb can
  const range = () => {
    const el = scroller.current
    const tr = track.current
    const th = thumb.current
    if (!el || !tr || !th) return null
    return { el, tr, th, max: el.scrollWidth - el.clientWidth, room: tr.clientWidth - th.offsetWidth }
  }
  // Where the thumb is and how long: set straight on it, as the guide scrolls many times a second
  const place = () => {
    const el = scroller.current
    const tr = track.current
    const th = thumb.current
    if (!el || !tr || !th) return
    const max = el.scrollWidth - el.clientWidth
    const size = max > 0 ? Math.max(MIN_THUMB, tr.clientWidth * el.clientWidth / el.scrollWidth) : 0
    th.style.width = size + 'px'
    th.style.transform = `translateX(${max > 0 ? (tr.clientWidth - size) * el.scrollLeft / max : 0}px)`
  }
  useEffect(() => {
    const el = scroller.current
    const tr = track.current
    if (!el || !tr) return
    let frame = 0
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; place() }) }
    el.addEventListener('scroll', later, { passive: true })
    const seen = new ResizeObserver(later)
    seen.observe(el)
    seen.observe(tr)
    // The wheel over the bar moves through time, as it does over the time bar at the top
    const onWheel = (e: WheelEvent) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!d) return
      e.preventDefault()
      onUse()
      el.scrollLeft += e.deltaMode === 1 ? d * 40 : d
    }
    tr.addEventListener('wheel', onWheel, { passive: false })
    place()
    return () => {
      el.removeEventListener('scroll', later)
      tr.removeEventListener('wheel', onWheel)
      seen.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [scroller, width, left]) // eslint-disable-line react-hooks/exhaustive-deps

  // Dragged by its thumb, or from anywhere on the bar (the thumb comes there first). The guide has pointer
  // handlers of its own, for dragging the grid: these presses are not for them.
  const drag = useRef<{ x: number, from: number } | null>(null)
  const down = (e: React.PointerEvent) => {
    e.stopPropagation()
    const r = range()
    if (!r || e.button !== 0 || r.max <= 0 || r.room <= 0) return
    onUse()
    if (e.target !== r.th) {
      const at = e.clientX - r.tr.getBoundingClientRect().left - r.th.offsetWidth / 2
      r.el.scrollLeft = Math.min(r.max, Math.max(0, at / r.room * r.max))
    }
    drag.current = { x: e.clientX, from: r.el.scrollLeft }
    r.tr.setPointerCapture(e.pointerId)
    r.tr.classList.add('dragging')
  }
  const move = (e: React.PointerEvent) => {
    e.stopPropagation()
    const d = drag.current
    const r = d && range()
    if (!d || !r || r.room <= 0) return
    r.el.scrollLeft = Math.min(r.max, Math.max(0, d.from + (e.clientX - d.x) / r.room * r.max))
  }
  const up = (e: React.PointerEvent) => {
    e.stopPropagation()
    if (!drag.current) return
    drag.current = null
    track.current?.classList.remove('dragging')
    track.current?.releasePointerCapture?.(e.pointerId)
  }
  return (
    <div className="g-hbar" style={{ marginLeft: left }}>
      <div
        className="g-hbar-track"
        ref={track}
        // (for the mouse only: with keys the guide is moved through by its own, and says where it is)
        aria-hidden="true"
        title="Drag to move through time"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="g-hbar-thumb" ref={thumb} />
      </div>
    </div>
  )
}

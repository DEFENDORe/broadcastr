// The guide under a pointer: a mouse that drags it about, a finger that drags along its time bar, and a finger held
// still on something, which opens what can be done with it. Scrolling with a finger is the browser's own.

import { useEffect, useRef } from 'react'

/** How long a finger rests on something before that is a hold and no tap */
const HOLD_MS = 450

/** The click that is about to come is for nobody */
function swallowClick (forMs: number) {
  const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
  window.addEventListener('click', stop, { capture: true, once: true })
  setTimeout(() => window.removeEventListener('click', stop, { capture: true }), forMs)
}

/**
 * A finger held still on a channel or a programme opens what can be done with it, as "i" does: a tap plays, and an
 * iPhone has no right click (it sends no `contextmenu` for a long press). Scrolling is the browser's own and ends it
 * (`pointercancel`), so the two scrollers are as they were.
 */
export function useHold () {
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>, x: number, y: number, fired: number }>(
    { x: 0, y: 0, fired: 0 }
  )
  const end = () => { clearTimeout(hold.current.timer); hold.current.timer = undefined }
  useEffect(() => end, [])
  return {
    /** A new touch, or a click: what was held before is done with */
    forget () { hold.current.fired = 0 },
    /** `held` does what it is for, and says whether there was anything under the finger */
    start (x: number, y: number, held: () => boolean) {
      end()
      hold.current.x = x
      hold.current.y = y
      hold.current.timer = setTimeout(() => {
        hold.current.timer = undefined
        if (held()) hold.current.fired = Date.now()
      }, HOLD_MS)
    },
    moved (x: number, y: number) {
      const h = hold.current
      if (h.timer && Math.abs(x - h.x) + Math.abs(y - h.y) > 10) end()
    },
    /** The finger is gone. The click that ends a hold is not for whatever opened under it. */
    ended (e: React.PointerEvent) {
      if (hold.current.timer) end()
      else if (e.type === 'pointerup' && e.pointerType === 'touch' && hold.current.fired) {
        if (Date.now() - hold.current.fired <= 60_000) swallowClick(400)
        hold.current.fired = 0
      }
    },
    /** A right click came: true when it is an Android phone's, sent for a hold that has been answered */
    answered () {
      if (hold.current.timer) end()
      return !!hold.current.fired
    },
  }
}

interface Dragged {
  x: number
  y: number
  left: number
  top: number
  moved: boolean
  /** On the time bar it only moves through time */
  timeOnly: boolean
  nx?: number
  ny?: number
  raf?: number
}

/** Dragging the guide about. `sp` is what scrolls, `box` the guide itself. */
export function useDrag (
  sp: { scrollLeft: number, scrollTop: number },
  box: React.RefObject<HTMLDivElement | null>
) {
  const drag = useRef<Dragged | null>(null)
  const dragging = useRef(false)
  const goThere = (d: Dragged) => {
    if (d.nx !== undefined) sp.scrollLeft = d.nx
    if (d.ny !== undefined) sp.scrollTop = d.ny
  }
  return {
    dragging,
    start (e: React.PointerEvent, timeOnly: boolean) {
      drag.current = { x: e.clientX, y: e.clientY, left: sp.scrollLeft, top: sp.scrollTop, moved: false, timeOnly }
    },
    /** True: the guide goes with the pointer */
    move (e: React.PointerEvent): boolean {
      const d = drag.current
      if (!d) return false
      const dx = e.clientX - d.x, dy = e.clientY - d.y
      if (!d.moved && (d.timeOnly ? Math.abs(dx) : Math.abs(dx) + Math.abs(dy)) < 6) return false
      if (!d.moved) {
        d.moved = true
        dragging.current = true
        box.current!.setPointerCapture(e.pointerId)
        box.current!.classList.add('dragging')
      }
      // Mice report far more often than the screen redraws: move once per frame, to the latest position
      d.nx = d.left - dx
      d.ny = d.timeOnly ? undefined : d.top - dy
      if (!d.raf) d.raf = requestAnimationFrame(() => { d.raf = 0; goThere(d) })
      return true
    },
    end (e: React.PointerEvent) {
      const d = drag.current
      if (d?.moved) {
        dragging.current = false
        // Land exactly where the mouse let go
        if (d.raf) {
          cancelAnimationFrame(d.raf)
          d.raf = 0
          goThere(d)
        }
        box.current!.classList.remove('dragging')
        box.current!.releasePointerCapture?.(e.pointerId)
        // Swallow the click that follows a drag
        swallowClick(0)
      }
      drag.current = null
    },
  }
}

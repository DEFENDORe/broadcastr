// A finger held still on a line of a list, or a right click on it: what can be done with it opens. A tap still does
// what it did, and scrolling is the browser's own: it ends the hold (`pointercancel`), as does moving the finger.
// The guide has this by itself (`startHold` in guide/Guide.tsx), as there the place says what is held.

import { useEffect, useRef } from 'react'

const HOLD_MS = 450
/** How far a finger may wander and still be holding (px) */
const STILL = 10

/** What to put on each line, by its id: `{...hold(id)}` */
export function useHold (open: (id: string) => void) {
  const latest = useRef(open)
  latest.current = open
  const at = useRef<{ timer?: ReturnType<typeof setTimeout>, x: number, y: number, fired: boolean }>(
    { x: 0, y: 0, fired: false }
  )
  const end = () => { clearTimeout(at.current.timer); at.current.timer = undefined }
  useEffect(() => end, [])
  const lift = () => {
    end()
    if (!at.current.fired) return
    // The click that ends the hold is not for whatever opened under the finger, nor for the line itself
    const stop = (e: Event) => { e.stopPropagation(); e.preventDefault() }
    window.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 400)
  }
  const held = () => {
    at.current.fired = true
    // (on the window: a dialog lies over the line by the time the finger lifts)
    window.addEventListener('pointerup', lift, { capture: true, once: true })
  }
  return (id: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      end()
      at.current = { x: e.clientX, y: e.clientY, fired: false }
      if (e.pointerType !== 'touch') return
      at.current.timer = setTimeout(() => {
        at.current.timer = undefined
        held()
        latest.current(id)
      }, HOLD_MS)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = at.current
      if (h.timer && Math.abs(e.clientX - h.x) + Math.abs(e.clientY - h.y) > STILL) end()
    },
    onPointerUp: end,
    onPointerCancel: end,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      end()
      // (an Android phone sends a right click for the same hold: that has been answered. Should it come first, the
      // finger is still down, and its lifting is no press either)
      if (at.current.fired) return
      if (e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'touch') held()
      latest.current(id)
    },
  })
}

// Dragging a line of a list to another place with the mouse. It only says where the line is as it goes: the
// list draws that, and keeps it when the button comes up. The buttons on each line stay the way for everything
// that isn't a mouse.

/** How near the top or bottom of the list the mouse makes it scroll (px), and how fast at most (px a frame) */
const EDGE = 40
const FASTEST = 16

/**
 * Follows the mouse from a press on a line's handle. `box` holds the lines, each marked `data-line` with its id
 * and drawn in the order last given to `onOrder`. A line stays among those of its part (`parts`: id to part).
 * `onEnd` hears the order it was let go in, or nothing when Esc gave it up.
 */
export function dragLine (
  box: HTMLElement, id: string, startY: number, parts: Map<string, string>,
  onOrder: (ids: string[]) => void, onEnd: (ids: string[] | null) => void
) {
  let y = startY
  let frame = 0
  let last: string[] | null = null
  const middle = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }
  const place = () => {
    const rows = Array.from(box.querySelectorAll<HTMLElement>('[data-line]'))
    const order = rows.map((r) => r.dataset.line ?? '')
    const at = order.indexOf(id)
    if (at < 0) return
    const part = parts.get(id)
    let to = at
    // (past the middle of the next line it changes places with it: lines of one height never swap back)
    while (to > 0 && parts.get(order[to - 1]) === part && y < middle(rows[to - 1])) to--
    if (to === at) while (to < rows.length - 1 && parts.get(order[to + 1]) === part && y > middle(rows[to + 1])) to++
    if (to === at) return
    order.splice(at, 1)
    order.splice(to, 0, id)
    last = order
    onOrder(order)
  }
  const tick = () => {
    const r = box.getBoundingClientRect()
    const over = y < r.top + EDGE ? y - (r.top + EDGE) : y > r.bottom - EDGE ? y - (r.bottom - EDGE) : 0
    if (over) {
      const before = box.scrollTop
      box.scrollTop += Math.max(-FASTEST, Math.min(FASTEST, Math.round(over / 3)))
      if (box.scrollTop !== before) place()
    }
    frame = requestAnimationFrame(tick)
  }
  const end = (ids: string[] | null) => {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', onCancel)
    document.documentElement.classList.remove('dragging-line')
    onEnd(ids)
  }
  const onMove = (e: PointerEvent) => { y = e.clientY; place() }
  const onUp = () => end(last)
  const onCancel = () => end(null)
  const onKey = (e: KeyboardEvent) => {
    // (every key is the drag's meanwhile, so Esc doesn't close the dialog behind it)
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.key === 'Escape') end(null)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', onCancel)
  document.documentElement.classList.add('dragging-line')
  frame = requestAnimationFrame(tick)
}

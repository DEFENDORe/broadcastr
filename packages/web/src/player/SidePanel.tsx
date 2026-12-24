// What is shown beside the picture while it plays: a game's numbers (StatsPanel.tsx), or what TMDB knows of a
// film, an episode or a programme (AboutPanel.tsx). Nobody opens these to stop watching, so they never lie over the
// picture: on a big player the picture makes room and they are the column beside it; the small player on a page
// keeps its place, and they go beside or under it. Both are one frame, so they look and behave alike.

import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

/** The two of them, as the player's panels call them */
export type Side = 'stats' | 'about'
export const isSide = (panel: string | null | undefined): panel is Side => panel === 'stats' || panel === 'about'

/** The TV layout: what a key does to the column, while the picture has the keys. False: it isn't the column's. */
export type SideKeys = (key: string) => boolean

/** Room beside the small player from this width on (px); with less, it goes under it */
const BESIDE = 340

/** The small player on a page: beside it where there is room, else under it, over the rest of the page */
export function SideSheet ({ close, host, label, children }: {
  close: () => void
  host: RefObject<HTMLElement | null>
  label: string
  children: ReactNode
}) {
  const [at, setAt] = useState<React.CSSProperties>()
  // (not a layout effect: when this opens with the player, the player isn't in `host` yet at that point)
  useEffect(() => {
    const place = () => {
      const box = host.current?.getBoundingClientRect()
      if (!box) return
      const room = innerWidth - box.right
      setAt(room >= BESIDE
        ? { top: 0, bottom: 0, right: 0, width: Math.min(420, room - 12) }
        : { top: Math.round(box.bottom), bottom: 0, left: 0, right: 0 })
    }
    place()
    const watch = new ResizeObserver(place)
    if (host.current) watch.observe(host.current)
    addEventListener('resize', place)
    return () => { watch.disconnect(); removeEventListener('resize', place) }
  }, [host])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      close()
    }
    addEventListener('keydown', esc, true)
    return () => removeEventListener('keydown', esc, true)
  }, [close])
  if (!at) return null
  return createPortal(
    // (what is pressed here isn't pressed on the player, whose child this is to React)
    <aside
      className={'gs-side sheet' + (at.left === 0 ? ' under' : '')}
      style={at}
      aria-label={label}
      onKeyDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      data-nav-section="stats"
    >
      {children}
    </aside>,
    document.body,
  )
}

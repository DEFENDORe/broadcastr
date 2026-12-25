// What is shown beside the picture while it plays: a game's numbers (StatsPanel.tsx), or what TMDB knows of a
// film, an episode or a programme (AboutPanel.tsx). Nobody opens these to stop watching, so they never lie over the
// picture: on a big player the picture makes room and they are the column beside it. The small player on a page
// has them as a dialog over the page, the same one a programme's card opens (views/programme/Details.tsx). Both
// are one frame, so they look and behave alike.

import { useEffect, useRef, type ReactNode } from 'react'

/** The two of them, as the player's panels call them */
export type Side = 'stats' | 'about'
export const isSide = (panel: string | null | undefined): panel is Side => panel === 'stats' || panel === 'about'

/** The TV layout: what a key does to the column, while the picture has the keys. False: it isn't the column's. */
export type SideKeys = (key: string) => boolean

/**
 * Around a dialog that the player opens over the page: what is pressed in it isn't pressed on the player, whose
 * child it is to React wherever it is drawn, and the focus goes back to where it was when it closes.
 */
export function OverPage ({ children }: { children: ReactNode }) {
  const from = useRef(document.activeElement as HTMLElement | null)
  useEffect(() => () => from.current?.focus?.({ preventScroll: true }), [])
  return (
    <div
      style={{ display: 'contents' }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

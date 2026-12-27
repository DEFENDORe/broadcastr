// The guide's pop-up: what can be done with a programme, right where you clicked it (a click, or a right click).

import { useEffect } from 'react'
import type { Channel } from '@broadcastr/core/types'
import { createStore, useStore } from '../../lib/store'
import type { Block } from '../../guide/blocks'
import { isTopScope } from '../../input/spatial'
import { ProgrammeCard, usePlace } from './ProgrammeCard'
import { openProgramme } from './store'

interface Menu {
  ch: Channel
  block: Block
  at: { x: number, y: number }
  lineup: Channel[]
  favIds: string[] | null
}
const menuStore = createStore<{ menu: Menu | null }>({ menu: null })
export const openProgrammeMenu = (
  ch: Channel,
  block: Block,
  at: { x: number, y: number },
  lineup: Channel[],
  favIds: string[] | null
) =>
  menuStore.set({ menu: { ch, block, at, lineup, favIds } })
const closeMenu = () => menuStore.set({ menu: null })

export function ProgrammeMenu () {
  const menu = useStore(menuStore, (s) => s.menu)
  // (a new one for every programme, so it is placed and drawn afresh)
  return menu?.block.p ? <Popup key={`${menu.ch.id}|${menu.block.start}|${menu.at.x}|${menu.at.y}`} {...menu} /> : null
}

function Popup ({ ch, block, at, lineup, favIds }: Menu) {
  // Down from the pointer, or up from it where there is no room below
  const { ref, place } = usePlace((_width, height) => ({
    left: at.x,
    top: at.y + height + 8 > window.innerHeight ? at.y - height : at.y,
  }))
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopScope(ref.current)) { e.stopPropagation(); closeMenu() }
    }
    // (a question that this menu led to lies over it, and is answered without closing it)
    const away = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && isTopScope(ref.current)) closeMenu()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', closeMenu)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', closeMenu)
    }
  }, [ref])

  return (
    <div ref={ref} className="pmenu" style={place ?? { left: at.x, top: at.y, visibility: 'hidden' }} data-nav-scope>
      <ProgrammeCard
        ch={ch}
        block={block}
        lineup={lineup}
        favIds={favIds}
        onMore={() => { closeMenu(); openProgramme(ch, block, lineup, favIds, place) }}
        onDone={closeMenu}
      />
    </div>
  )
}

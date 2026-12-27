// What the programme dialogs are about: set, then open one.

import type { Channel } from '@broadcastr/core/types'
import { createStore } from '../../lib/store'
import { openDialog } from '../../app/nav'
import type { Block } from '../../guide/blocks'

/** What the dialogs act on (set before opening). */
export const programmeStore = createStore<{
  ch: Channel | null
  block: Block | null
  lineup: Channel[]
  favIds: string[] | null
  /** Where the pop-up was that this opens out from. Without it, the middle of the screen. */
  at?: { left: number, top: number }
  /** Opened over the full-screen picture, about what plays there: how to get to the stream's own details */
  over?: () => void
}>({ ch: null, block: null, lineup: [], favIds: null })

/**
 * Whether what the guide's highlight is on is on right now (Live TV says so), and so what OK does there: watch it,
 * or open what can be done with it. For the hints (ui/ButtonHints.tsx).
 */
export const litStore = createStore<{ now: boolean }>({ now: true })

export function openProgramme (
  ch: Channel,
  block: Block | null,
  lineup: Channel[],
  favIds: string[] | null,
  at?: { left: number, top: number },
  over?: () => void
) {
  programmeStore.set({ ch, block, lineup, favIds, at, over })
  openDialog({ kind: 'programme' })
}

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
}>({ ch: null, block: null, lineup: [], favIds: null })

export function openProgramme (
  ch: Channel,
  block: Block | null,
  lineup: Channel[],
  favIds: string[] | null,
  at?: { left: number, top: number }
) {
  programmeStore.set({ ch, block, lineup, favIds, at })
  openDialog({ kind: 'programme' })
}

// The shape of the picture: whole, enlarged so that its bars are off the screen, or stretched over all of it. Set by
// hand for a channel and kept on the device: one that sends old programmes with bars round them always does.
// (A phone has a button and a pinch of its own for this: fill.tsx.)

import { createStore, useStore } from '../lib/store'
import { PerThing } from './perThing'
import type { PlayItem } from './state'

export type Shape = 'zoom' | 'stretch'
export const SHAPES: [Shape | undefined, string, string][] = [
  [undefined, 'Whole', 'As it is sent'],
  ['zoom', 'Zoom', 'Larger: bars that are part of the picture go'],
  ['stretch', 'Stretch', 'Fills the screen, whatever its shape'],
]
const kept = new PerThing('bcr.shapes', 200, (v): v is Shape => v === 'zoom' || v === 'stretch')

/** What it is kept for: the channel, or this film, recording or show */
const idOf = (item: PlayItem) => {
  switch (item.kind) {
    case 'live': case 'catchup': return item.channel.id
    case 'recording': return item.recording.channelId
    case 'episode': return item.series.id
    case 'movie': return item.movie.id
  }
}
const store = createStore({ n: 0 })
/** The shape for what plays, if it isn't the whole picture */
export function useShape (item: PlayItem | null): Shape | undefined {
  useStore(store, (s) => s.n)
  return item ? kept.get(idOf(item)) : undefined
}
export function setShape (item: PlayItem, shape: Shape | undefined) {
  kept.set(idOf(item), shape)
  store.set((s) => ({ n: s.n + 1 }))
}

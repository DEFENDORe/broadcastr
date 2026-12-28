// How fast a film, an episode, a recording or a programme from the archive plays: somebody's choice, for what is on.
// It goes on to the next episode of the show, and is ordinary again for anything else. Not on a live channel,
// which can't be ahead of itself, nor while two devices keep in step, as those use the speed themselves.

import { togetherStore } from '../app/togetherStore'
import { toast } from '../app/state'
import { createStore, useStore } from '../lib/store'
import { player } from './controller'
import { note } from './note'
import { nextRate, SPEEDS, tooFast } from './speedSums'
import { playerStore, type PlayItem } from './state'

const speedStore = createStore({ rate: 1 })
export const useSpeed = () => useStore(speedStore, (s) => s.rate)
export const speedName = (rate: number) => (rate === 1 ? 'Normal' : `${rate}×`)

/** Can what is playing be played faster or slower? */
export const canSpeed = (item: PlayItem | null) => {
  const { with: other, led } = togetherStore.get()
  return !!item && item.kind !== 'live' && !other && !led.length
}

function put (rate: number) {
  const v = player.video
  v.preservesPitch = true
  // (the default is what the browser goes back to with every new source, which a skip in a converted film is)
  v.defaultPlaybackRate = rate
  v.playbackRate = rate
  if (rate !== speedStore.get().rate) speedStore.set({ rate })
}

export function setSpeed (rate: number) {
  if (!canSpeed(playerStore.get().item)) return
  dry = []
  put(rate)
  note(rate === 1 ? 'Normal speed' : speedName(rate), 'clock')
}
/** The next one up or down (the keys > and <) */
export function speedStep (by: 1 | -1) {
  const at = SPEEDS.indexOf(speedStore.get().rate)
  const next = SPEEDS[at + by]
  if (next) setSpeed(next)
}

let item: PlayItem | null = playerStore.get().item
let status = playerStore.get().status
/** When it ran dry at this speed */
let dry: number[] = []

playerStore.subscribe(() => {
  const s = playerStore.get()
  const was = item
  const before = status
  item = s.item
  status = s.status
  const { rate } = speedStore.get()
  if (rate === 1) return
  const next = nextRate(rate, was, item)
  if (next !== rate) { put(next); return }
  if (rate > 1 && status === 'buffering' && before === 'playing' && !player.video.seeking) {
    dry.push(performance.now())
    if (tooFast(dry)) {
      put(1)
      toast('It doesn’t come in fast enough for that, so it plays at its normal speed again.')
    }
  }
})
togetherStore.subscribe(() => {
  if (speedStore.get().rate !== 1 && !canSpeed(playerStore.get().item)) put(1)
})

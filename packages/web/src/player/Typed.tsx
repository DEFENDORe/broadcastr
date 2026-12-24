// Typing a channel's number in full screen: the number as it is typed, with the channel it stands for, and after a
// short pause that channel. A 0 by itself is the last channel, as on many TVs' remotes.

import { createStore, useStore } from '../lib/store'
import { channelsFor } from '../data/queries'
import { player } from './controller'
import { toLastChannel } from './lastChannel'
import { playerStore } from './state'
import { byNumber, type Place } from './trail'

/** After the last digit (ms): long enough to find the next one on a remote */
const PAUSE = 1500
const LONGEST = 5

const typedStore = createStore<{ digits: string, to?: Place, missing: boolean }>({ digits: '', missing: false })
let timer: ReturnType<typeof setTimeout> | undefined

/** Is a number being typed? Then OK goes there at once, and Back forgets it */
export const isTyping = () => !!typedStore.get().digits && !typedStore.get().missing
export function forgetTyped () {
  clearTimeout(timer)
  typedStore.set({ digits: '', to: undefined, missing: false })
}

/** In the list up and down go through first, then in all channels */
const find = async (digits: string) => {
  const { lineup } = playerStore.get()
  return byNumber(Number(digits), [lineup]) ?? byNumber(Number(digits), [await channelsFor('all').catch(() => [])])
}

export function typeDigit (digit: string) {
  const digits = ((isTyping() ? typedStore.get().digits : '') + digit).slice(-LONGEST)
  typedStore.set({ digits, to: undefined, missing: false })
  clearTimeout(timer)
  timer = setTimeout(() => { void goToTyped() }, PAUSE)
  void find(digits).then((to) => { if (typedStore.get().digits === digits) typedStore.set({ to }) })
}

export async function goToTyped () {
  clearTimeout(timer)
  const { digits } = typedStore.get()
  // (a number is typed over a picture: closed since, it tunes nothing. The timer opened the player again.)
  if (!playerStore.get().item) { forgetTyped(); return }
  if (!Number(digits)) {
    forgetTyped()
    void toLastChannel()
    return
  }
  const to = await find(digits)
  if (typedStore.get().digits !== digits) return
  if (!to) {
    typedStore.set({ missing: true })
    timer = setTimeout(forgetTyped, PAUSE)
    return
  }
  forgetTyped()
  if (!playerStore.get().item) return
  void player.play({ kind: 'live', channel: to.channel }, { lineup: to.lineup, here: true })
}

export function TypedNumber () {
  const { digits, to, missing } = useStore(typedStore, (s) => s)
  if (!digits) return null
  return (
    <div className="pc-typed" role="status" aria-live="polite">
      <b>{digits}</b>
      <span>{missing ? 'No channel has this number' : Number(digits) ? to?.channel.name : 'Last channel'}</span>
    </div>
  )
}

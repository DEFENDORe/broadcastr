// The seek bar as it is this moment, for whoever moves along it: the bar itself, and a phone used as the remote.

import { programmeNow } from './about'
import { player } from './controller'
import { placeOnBar, reachOf } from './reach'
import { playerStore } from './state'

export const reachNow = () => reachOf(playerStore.get(), programmeNow(), Date.now())

/** Goes to a place on the bar, counted as the bar counts (Reach) */
export function seekOnBar (to: number) {
  const p = playerStore.get()
  const there = placeOnBar(p, programmeNow(), Date.now(), to)
  // (keeping in step with another device: that one goes there, and this one with it. A channel's place is a time
  // of day; any other is told as the player counts, as the bar of a programme that is still on counts otherwise.)
  if (player.person({ what: 'seek', to: p.live || 'play' in there ? to : there.seek })) return
  if ('play' in there) void player.play(there.play, { here: true })
  else player.seekLive(there.seek)
}

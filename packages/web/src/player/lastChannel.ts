// Back to the channel that was on before this one, as a TV's remote does it: press it again and the two change places.

import { toast } from '../app/state'
import { channelsFor } from '../data/queries'
import { player } from './controller'
import { isTv, playerStore } from './state'
import { Trail, sameChannel, type Place } from './trail'

const trail = new Trail()

const placeNow = (): Place | null => {
  const { item, lineup } = playerStore.get()
  return isTv(item) && (item?.kind === 'live' || item?.kind === 'catchup') ? { channel: item.channel, lineup } : null
}

export function installLastChannel () {
  let item = playerStore.get().item
  playerStore.subscribe(() => {
    // (the player says where it is twice a second: only another item is of interest)
    const now = playerStore.get().item
    if (now === item) return
    item = now
    trail.moved(placeNow(), Date.now())
  })
}

/** Before anything was watched here: what this profile watched last, on any device */
async function watchedBefore (): Promise<Place | null> {
  const on = placeNow()
  const recent = await channelsFor('recent').catch(() => [])
  const channel = recent.find((c) => !on || !sameChannel(c, on.channel))
  if (!channel) return null
  return { channel, lineup: on?.lineup.some((c) => sameChannel(c, channel)) ? on.lineup : recent }
}

export async function toLastChannel () {
  const to = trail.last ?? await watchedBefore()
  if (!to) { toast('There is no other channel to go back to yet.'); return }
  void player.play({ kind: 'live', channel: to.channel }, { lineup: to.lineup })
}

// Which group a list of channels is. Live TV and the list over the picture say so of the lists they show; the
// player keeps the list a channel was found in, so "Now playing" can go back to the group it was started from
// (one of your own, Favourites, All) and not to the one its provider has it in.

import type { Channel } from '@broadcastr/core/types'
import { playerStore } from './state'
import { sameChannel } from './trail'

const groups = new WeakMap<Channel[], string>()

export const listIs = (list: Channel[], group: string) => { groups.set(list, group) }
export const groupOfList = (list: Channel[]) => groups.get(list)

/**
 * The channel that plays was picked again from another list: channel up and down go through that one from now on.
 * It isn't opened again, so nobody else says so: out of a group of one channel, up and down led nowhere.
 */
export function withList (channel: Channel, list: Channel[]) {
  const { item } = playerStore.get()
  if (item?.kind !== 'live' || !sameChannel(item.channel, channel) || !list.length) return
  playerStore.set({ lineup: list })
}

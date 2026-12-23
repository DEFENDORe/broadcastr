// Which group a list of channels is. Live TV and the list over the picture say so of the lists they show; the
// player keeps the list a channel was found in, so "Now playing" can go back to the group it was started from
// (one of your own, Favourites, All) and not to the one its provider has it in.

import type { Channel } from '@broadcastr/core/types'

const groups = new WeakMap<Channel[], string>()

export const listIs = (list: Channel[], group: string) => { groups.set(list, group) }
export const groupOfList = (list: Channel[]) => groups.get(list)

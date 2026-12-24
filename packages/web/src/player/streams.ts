// Every stream of the channel that is playing (HD, FHD, a backup, the same channel from another provider), to change
// between them in the player. The list a channel was started from may know only some of them: a favourite is one
// stream, and a provider's group has those that are in it. So the server is asked, once for each channel.

import type { ChannelWithVariants } from '@broadcastr/core/lib/variants'
import { backend } from '../backend'
import { playerStore, type PlayerState } from './state'

const NONE: ChannelWithVariants[] = []

/** The one that plays first at the front (a selector for `usePlayer`). Empty: it has no other. */
export function streamsOf (s: PlayerState): ChannelWithVariants[] {
  const ch = s.item?.kind === 'live' ? s.item.channel : undefined
  if (!ch) return NONE
  const asked = s.streams.some((v) => v.id === ch.id)
  const list = asked ? s.streams : ch.variants ?? NONE
  return list.length > 1 ? list : NONE
}

/**
 * While a programme from the archive plays: the versions of its channel that keep one, when there is more than
 * one to pick from. The one it plays from is `via`, or the one marked `keepsFirst`.
 */
export function archiveStreamsOf (s: PlayerState): ChannelWithVariants[] {
  const ch = s.item?.kind === 'catchup' ? s.item.channel : undefined
  if (!ch || !s.streams.some((v) => v.id === ch.id)) return NONE
  const list = s.streams.filter((v) => v.keeps)
  return list.length > 1 ? list : NONE
}

const playingId = () => {
  const { item } = playerStore.get()
  return item?.kind === 'live' || item?.kind === 'catchup' ? item.channel.id : undefined
}

export async function askStreams () {
  const id = playingId()
  if (!id) return
  const streams = await backend.streams(id).catch(() => null)
  if (streams && id === playingId()) playerStore.set({ streams })
}

export function followStreams () {
  let playing = playingId()
  let timer: ReturnType<typeof setTimeout> | undefined
  playerStore.subscribe(() => {
    const id = playingId()
    if (id === playing) return
    playing = id
    clearTimeout(timer)
    // (channels are flicked through: only the one somebody stays on is asked about)
    if (id) timer = setTimeout(() => void askStreams(), 400)
  })
}

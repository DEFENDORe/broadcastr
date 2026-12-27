// The channel in the picture and the programme that is on it there, as the guide would have them: for what can be
// done with it (views/programme), asked for from the player. Rewound, that is the programme that is watched.

import type { Channel } from '@broadcastr/core/types'
import type { Block } from '../guide/blocks'
import { epg, findAt } from '../guide/epg'
import { playingGuide } from './channelGuide'
import { rewoundTo } from './position'
import { playerStore, type PlayItem } from './state'

/** Null: what plays is no channel */
export function onScreen (item: PlayItem | null): { ch: Channel, block: Block | null } | null {
  if (item?.kind === 'catchup') {
    const p = item.programme
    return { ch: item.channel, block: { start: p.start, stop: p.stop, p } }
  }
  if (item?.kind !== 'live') return null
  const s = playerStore.get()
  const key = playingGuide(s)
  const p = key ? findAt(epg.get(key), rewoundTo(s) || Date.now()) : undefined
  return { ch: item.channel, block: p ? { start: p.start, stop: p.stop, p } : null }
}

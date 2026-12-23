// Which guide the channel that is playing has. The player holds on to a channel as it was when it was picked, for
// hours at times. Meanwhile its guide may be chosen by hand, here or on another device, or read for the first time.

import type { Channel } from '@broadcastr/core/types'
import { appStore } from '../app/state'
import { backend } from '../backend'
import { playerStore, type PlayerState } from './state'

const liveChannel = (s: PlayerState) => (s.item?.kind === 'live' ? s.item.channel : undefined)

/** A channel and its other versions, which share a guide */
export const versionIds = (ch: Channel) => [...new Set([ch, ...(ch.variants ?? [])].map((v) => v.id))]

/** The guide of the live channel that is playing (a selector for `usePlayer`) */
export function playingGuide (s: PlayerState): string | undefined {
  const ch = liveChannel(s)
  return ch && s.guide?.channelId === ch.id ? s.guide.epgKey : ch?.epgKey
}

const versions = () => {
  const v = appStore.get().versions
  return [v.pins, v.epg].join('.')
}

/** Asks the server again when a match or a guide changed, and for every channel started from an older list */
export function followGuide () {
  let seen = versions()
  let playing = liveChannel(playerStore.get())?.id
  let changed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // (a guide being read says so many times a second, and channels are flicked through: one question after all that)
  const ask = () => {
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const ch = liveChannel(playerStore.get())
      if (!ch) return
      const asked = timer
      const epgKey = await backend.guideOf(versionIds(ch)).catch(() => null)
      if (epgKey !== null && asked === timer) playerStore.set({ guide: { channelId: ch.id, epgKey } })
    }, 300)
  }
  appStore.subscribe(() => {
    const v = versions()
    if (v === seen) return
    seen = v
    changed = true
    ask()
  })
  playerStore.subscribe(() => {
    const id = liveChannel(playerStore.get())?.id
    if (id === playing) return
    playing = id
    if (id && changed) ask()
  })
}

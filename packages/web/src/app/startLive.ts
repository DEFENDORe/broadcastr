// Starting on the channel that was on last, as a TV does when it is switched on: for a device that is there for
// watching television. A setting of the device (Settings → General), off unless somebody turns it on. The channel
// is the profile's last, on any device, and plays in the list it is found in: the group that was open here last
// if it has the channel, so that up and down go on from there. A locked channel is left alone: nobody is asked
// for a PIN for having opened the app.

import { channelsFor } from '../data/queries'
import { channelOrder } from '../data/channelOrder'
import { isCouch } from '../input/couch'
import { player } from '../player/controller'
import { listIs } from '../player/listGroup'
import { playerStore } from '../player/state'
import { sameChannel } from '../player/trail'
import { appStore } from './state'
import { replaceView } from './nav'

const KEY = 'broadcastr.startLive'

export const startsLive = () => localStorage.getItem(KEY) === '1'
export function setStartsLive (on: boolean) {
  if (on) localStorage.setItem(KEY, '1')
  else localStorage.removeItem(KEY)
}

export async function startLive () {
  if (!startsLive() || !appStore.get().sources.length) return
  const recent = await channelsFor('recent').catch(() => [])
  const last = recent[0]
  if (!last || last.locked) return
  const key = localStorage.getItem('broadcastr.liveGroup')
  const group = key ? await channelsFor(key, channelOrder()).catch(() => []) : []
  const there = group.find((c) => sameChannel(c, last))
  // (somebody was quicker and picked something themselves)
  if (playerStore.get().item) return
  if (there && key) listIs(group, key)
  replaceView('live')
  void player.play(
    { kind: 'live', channel: there ?? last },
    { lineup: there ? group : recent, here: true, ...(isCouch() ? { mode: 'full' as const } : {}) }
  )
}

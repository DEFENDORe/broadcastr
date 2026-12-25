// Starting on the channel that was on last, as a TV does when it is switched on: for a device that is there for
// watching television. A setting of the device (Settings → General), off unless somebody turns it on. The channel
// is the profile's last, on any device, and plays in the list it is found in: the group that was open here last
// if it has the channel, so that up and down go on from there. A locked channel is left alone: nobody is asked
// for a PIN for having opened the app. And only if something was playing when the app was last left: whoever
// stopped the video and then closed the app was done watching.

import { channelsFor } from '../data/queries'
import { channelOrder } from '../data/channelOrder'
import { isCouch } from '../input/couch'
import { player } from '../player/controller'
import { listIs } from '../player/listGroup'
import { playerStore } from '../player/state'
import { onShellMessage } from '../shell/shell'
import { sameChannel } from '../player/trail'
import { appStore } from './state'
import { replaceView } from './nav'

const KEY = 'broadcastr.startLive'

export const startsLive = () => localStorage.getItem(KEY) === '1'
export function setStartsLive (on: boolean) {
  if (on) localStorage.setItem(KEY, '1')
  else localStorage.removeItem(KEY)
}

/** Was something playing here when the app was last left? '0': no. (Nothing kept yet: as it was before this.) */
const PLAYING = 'broadcastr.wasPlaying'
/** A video that ended this shortly before the app was left (ms) ended because it was left */
const WITH_IT = 1500

/** Keeps note of whether something plays, for the next time the app is opened */
function followPlaying () {
  const keep = (on: boolean) => { try { localStorage.setItem(PLAYING, on ? '1' : '0') } catch { /* storage off */ } }
  let on = !!playerStore.get().item
  let since = 0
  // The app being left ends what plays (a TV's Home button, a tab that is closed): that isn't somebody stopping it
  let leaving = false
  keep(on)
  playerStore.subscribe(() => {
    const now = !!playerStore.get().item
    if (now === on) return
    on = now
    since = Date.now()
    if (now) leaving = false
    if (now || !leaving) keep(now)
  })
  const left = () => {
    leaving = true
    if (!on && Date.now() - since < WITH_IT) keep(true)
  }
  onShellMessage((message) => { if (message === 'gone') left() })
  window.addEventListener('pagehide', left)
}

export async function startLive () {
  let was: string | null = null
  try { was = localStorage.getItem(PLAYING) } catch { /* storage off */ }
  followPlaying()
  if (!startsLive() || was === '0' || !appStore.get().sources.length) return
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

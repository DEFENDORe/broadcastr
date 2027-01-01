// Whether a channel is played by the app's own player, where the app has one (the Android TV app): yes, unless it was
// turned off on this device, or couldn't play that channel a moment ago, or something is wanted that only the page's
// player can do (`held`: two devices in step, and even volume, which need the video to be the browser's).

import { createStore } from '../lib/store'
import { shell } from '../shell/shell'

const KEY = 'bcr.ownPlayer'
const wanted = () => { try { return localStorage.getItem(KEY) !== '0' } catch { return true } }
export const ownPlayerStore = createStore({ on: wanted() })

export function chooseOwnPlayer (on: boolean) {
  ownPlayerStore.set({ on })
  failed.clear()
  try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '0') } catch { /* storage off or full */ }
}

/** So many channels it couldn't play, and it isn't the channels: until the app is opened again it is left alone */
const ENOUGH = 3
const failed = new Set<string>()
/** It couldn't play this one: the page's player gets it */
export const ownFailed = (channel: string) => { failed.add(channel) }

/** What keeps the video the browser's, each said by whoever needs it */
export const held: (() => boolean)[] = []

export const byOwnPlayer = (channel: string) =>
  !!shell?.ownPlayer && ownPlayerStore.get().on && failed.size < ENOUGH && !failed.has(channel)
  && !held.some((needs) => needs())

/** The kinds of picture it can show besides: HEVC and MPEG-2, where the device has a chip for them */
export const ownShows = (channel: string, codec: string) =>
  byOwnPlayer(channel) && !!shell?.ownPlayer?.shows.includes(codec)

// Whether something is played by the app's own player, where the app has one (the Android TV app): yes, unless it was
// turned off on this device, or couldn't play that very thing a moment ago, or something is wanted that only the page's
// player can do (`held`: two devices in step, and even volume, which need the video to be the browser's).

import type { ClientCaps } from '@broadcastr/core/play'
import { createStore } from '../lib/store'
import { shell } from '../shell/shell'

const KEY = 'bcr.ownPlayer'
const wanted = () => { try { return localStorage.getItem(KEY) !== '0' } catch { return true } }
export const ownPlayerStore = createStore({ on: wanted() })

export function chooseOwnPlayer (on: boolean) {
  ownPlayerStore.set({ on })
  channels.clear()
  films.clear()
  try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '0') } catch { /* storage off or full */ }
}

/** So many channels it couldn't play, and it isn't the channels: until the app is opened again it is left alone */
const ENOUGH = 3
const channels = new Set<string>()
/** (films are counted by themselves: an odd file says nothing about the channels) */
const films = new Set<string>()
/** It couldn't play this one: the page's player gets it */
export const ownFailed = (id: string, film = false) => { (film ? films : channels).add(id) }

/** What keeps the video the browser's, each said by whoever needs it */
export const held: (() => boolean)[] = []

const may = (id: string, failed: Set<string>) =>
  ownPlayerStore.get().on && failed.size < ENOUGH && !failed.has(id) && !held.some((needs) => needs())

export const byOwnPlayer = (channel: string) => !!shell?.ownPlayer && may(channel, channels)

/** A film, an episode, a recording or a programme from an archive: where the app is new enough to play those */
export const filmByOwnPlayer = (id: string) => !!shell?.ownPlayer?.films && may(id, films)

/** What it can play of films, for the server to go by: much that the page can't */
export const ownCaps = (page: ClientCaps): ClientCaps =>
  ({ ...page, ...shell?.ownPlayer?.films, own: true, hls: false })

/** The kinds of picture it can show besides: HEVC and MPEG-2, where the device has a chip for them */
export const ownShows = (channel: string, codec: string) =>
  byOwnPlayer(channel) && !!shell?.ownPlayer?.shows.includes(codec)

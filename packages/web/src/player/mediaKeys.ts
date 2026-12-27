// The system's own media controls: the play and pause keys of a keyboard, the buttons of headphones, a
// phone's lock screen, the "now playing" panel of a computer. They are told what plays, and what they ask
// for is done by the player like a press on its own buttons.
//
// Not in the TV apps: those hand their remote's and controller's buttons to the page themselves.

import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { shell } from '../shell/shell'
import { imageUrl } from '../ui/imageUrl'
import { itemPicture, itemSub } from './about'
import { closeVideo, player } from './controller'
import { itemTitle, playerStore, type PlayerState, type PlayItem } from './state'
import { placeOf, seekTarget } from './systemPlace'

/** The same press can arrive twice, from the system and as a key: only the first one counts (ms) */
const SAME_PRESS = 250
let pressed = -Infinity
export function firstPress () {
  const now = performance.now()
  const first = now - pressed > SAME_PRESS
  pressed = now
  return first
}

/** Further than this from where the system takes it to be (s), it is told again */
const DRIFT = 2

function words (item: PlayItem) {
  if (item.kind === 'episode') return { title: displayTitle(item.series.name), artist: itemSub(item) }
  if (item.kind === 'catchup') return { title: item.programme.title, artist: item.channel.name }
  return { title: itemTitle(item), artist: itemSub(item) }
}

/** The episode before: from its first seconds. Later than that the button means "from the beginning", as anywhere. */
function back () {
  if (playerStore.get().position > 10) player.goTo(0)
  else void player.episodeStep(-1)
}

export function installMediaKeys () {
  if (!('mediaSession' in navigator) || shell?.tv) return
  const session = navigator.mediaSession
  const on = (action: MediaSessionAction, run: ((d: MediaSessionActionDetails) => void) | null) => {
    // (a browser that doesn't know one of them says so by throwing)
    try { session.setActionHandler(action, run) } catch { /* it has no such button */ }
  }

  let shown = ''
  let buttons = ''
  let told: { position: number, duration: number, at: number, playing: boolean } | undefined

  const offer = (p: PlayerState) => {
    const { item } = p
    const toggle = (want: 'play' | 'pause') => () => {
      const paused = /paused|error/.test(playerStore.get().status)
      if (firstPress() && paused === (want === 'play')) player.togglePlay()
    }
    on('play', item && toggle('play'))
    on('pause', item && toggle('pause'))
    on('stop', item && (() => { if (firstPress()) closeVideo() }))
    const skips = !!item && (!p.live || p.timeshift)
    on('seekbackward', skips ? (d) => player.skip(-(d.seekOffset || 10)) : null)
    on('seekforward', skips ? (d) => player.skip(d.seekOffset || 30) : null)
    on('seekto', skips && !p.live ? (d) => player.goTo(seekTarget(playerStore.get(), d.seekTime ?? 0)) : null)
    const channels = item?.kind === 'live' && p.lineup.length > 1
    const episodes = item?.kind === 'episode'
    on('previoustrack', channels ? () => player.channelStep(-1) : episodes ? back : null)
    on('nexttrack', channels ? () => player.channelStep(1) : episodes ? () => void player.episodeStep(1) : null)
  }

  const follow = () => {
    const p = playerStore.get()
    const { item } = p
    const can = [item?.kind, p.live, p.timeshift, p.lineup.length > 1].join()
    if (can !== buttons) { buttons = can; offer(p) }

    const picture = item && itemPicture(item)
    const now = item ? JSON.stringify([words(item), picture]) : ''
    if (now !== shown) {
      shown = now
      session.metadata = item && new MediaMetadata({
        ...words(item),
        artwork: picture ? [{ src: new URL(imageUrl(picture, 480), location.href).href }] : [],
      })
    }

    const playing = p.status !== 'paused' && p.status !== 'error'
    session.playbackState = !item ? 'none' : playing ? 'playing' : 'paused'
    const at = item ? placeOf(p) : undefined
    const passed = told?.playing ? (performance.now() - told.at) / 1000 : 0
    const same = at && told
      // (the length of something still being recorded grows all the time)
      ? playing === told.playing && Math.abs(told.duration - at.duration) < DRIFT
        && Math.abs(told.position + passed - at.position) < DRIFT
      : !at && !told
    if (same) return
    told = at && { ...at, at: performance.now(), playing }
    try { session.setPositionState(at) } catch { /* not for this kind of stream */ }
  }
  playerStore.subscribe(follow)
}

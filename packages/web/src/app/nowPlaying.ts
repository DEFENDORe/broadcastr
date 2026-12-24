// "Now playing": jump to whatever is playing — its channel in its group on Live TV, or its movie / series page.
// Pressed again there, it is full screen.

import { createStore } from '../lib/store'
import { playerStore } from '../player/state'
import { whatPlays } from '../player/whatPlays'
import { watchedAt } from '../player/position'
import { groupOfList } from '../player/listGroup'
import { sameChannel } from '../player/trail'
import { backend } from '../backend'
import { isCouch } from '../input/couch'
import { enterPage } from '../input/spatial'
import { navigate, openDetail, navStore, recordingsTab } from './nav'
import { itemRef } from './remotes'
import { showFull } from '../player/fullscreen'

/**
 * Live TV listens to this: switch to `groupKey`, bring it into view in the list of groups, and focus `channelId` in
 * the guide/list, on the programme that is on at `time` (null: now). The guide then begins at the half hour of that
 * moment.
 */
export const liveReveal = createStore<{
  channelId: string | null
  groupKey: string | null
  time: number | null
  n: number
}>({ channelId: null, groupKey: null, time: null, n: 0 })

/** Opens a title's page, unless that is where we are (opening it again would only add a Back step) */
function openPage (kind: 'movie' | 'series', id: string) {
  const { detail, dialog } = navStore.get()
  if (detail?.kind === kind && detail.id === id && !dialog) return
  navigate(kind === 'movie' ? 'movies' : 'series')
  openDetail(kind, id)
}

export async function goToNowPlaying () {
  const playing = playerStore.get()
  const it = playing.item
  if (!it) return
  switch (it.kind) {
    case 'live': case 'catchup': {
      const ch = it.channel
      // The group it was started from, while that list still has it; else the one its provider has it in
      const from = playing.lineup.some((c) => sameChannel(c, ch)) ? groupOfList(playing.lineup) : undefined
      const groupKey = from ?? await backend.channelGroupKey(ch)
      localStorage.setItem('broadcastr.liveGroup', groupKey)
      // Live: the programme on now. Rewound, or from the archive: the one being watched, at the place in it
      // that plays (the guide has a line there)
      const time = watchedAt(playing) || whatPlays(itemRef(it), playing).at || null
      liveReveal.set((s) => ({ channelId: ch.id, groupKey, time, n: s.n + 1 }))
      navigate('live')
      break
    }
    case 'movie':
      openPage('movie', it.movie.id)
      break
    case 'episode':
      openPage('series', it.series.id)
      break
    case 'recording':
      recordingsTab.set('recorded')
      navigate('recordings')
      break
  }
  // On a TV the highlight goes there too, onto what is playing: one more press is full screen
  if (isCouch()) enterPage(undefined, true)
}

/** Where the app is, as far as "Now playing" goes: the page, what is open on it, and Live TV's group */
const place = () => {
  const { view, detail, dialog } = navStore.get()
  return JSON.stringify([view, detail, !!dialog, view === 'live' ? localStorage.getItem('broadcastr.liveGroup') : ''])
}
/**
 * What the last press went to and where that was (null: still on its way there), and whether somebody has looked
 * around in Live TV since
 */
let shown: { item: string, place: string | null, moved?: boolean } | null = null

/** Another press now is full screen: what is playing is where the last press went, and nobody has looked away */
const there = () => {
  const it = playerStore.get().item
  return !!it && shown?.item === JSON.stringify(itemRef(it)) && !shown.moved
    && (shown.place === null || shown.place === place())
}
/** … which the button says beforehand, with another picture (the side menu, with a mouse) */
export const nowPlayingNext = createStore({ full: false })
const say = () => nowPlayingNext.set({ full: there() })

/**
 * Somebody scrolling or moving about in Live TV, its groups or its channels: a wheel, a finger, the arrows of a
 * keyboard, a controller or a remote (which all arrive as keys), or a scrollbar that is dragged. Only what a
 * person does counts: the list scrolls by itself when it shows what is playing. Going to another page, another
 * group or another channel is seen as well, so that the button's picture is right.
 */
let watching = false
function watchMoves () {
  if (watching) return
  watching = true
  const inLive = (t: EventTarget | null) => t instanceof Element && !!t.closest('.groups, .live-main')
  const moved = (e: Event) => {
    if (!shown?.place || shown.moved || !inLive(e.target)) return
    shown.moved = true
    say()
  }
  let down = false
  addEventListener('wheel', moved, { capture: true, passive: true })
  addEventListener('touchmove', moved, { capture: true, passive: true })
  addEventListener('keydown', (e) => { if (/^(Arrow|Page|Home$|End$|Channel)/.test(e.key)) moved(e) }, true)
  // (a press on a scrollbar is a press on the list it is of, and the list scrolls while it is held)
  addEventListener('pointerdown', (e) => { down = inLive(e.target) }, true)
  addEventListener('pointerup', () => { down = false }, true)
  addEventListener('scroll', (e) => { if (down) moved(e) }, true)
  // A click in the list of groups is looking around too: another group, or a part of the list folded away.
  // (Which group Live TV is on is kept where no store tells of it: so it is looked at after every click.)
  addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('.groups')) moved(e)
    setTimeout(say)
  }, true)
  navStore.subscribe(say)
  playerStore.subscribe(say)
}

/**
 * The button itself: the first press goes to what is playing, and another one while still there puts it on the
 * full screen, be it right after the first or a minute later. Gone somewhere else meanwhile, or scrolled away
 * from it, it goes back first.
 */
export function nowPlayingOrFull () {
  const it = playerStore.get().item
  if (!it) return
  watchMoves()
  if (there()) { showFull(); return }
  const mine: NonNullable<typeof shown> = { item: JSON.stringify(itemRef(it)), place: null }
  shown = mine
  say()
  void goToNowPlaying().then(() => { if (shown === mine) { mine.place = place(); say() } })
}

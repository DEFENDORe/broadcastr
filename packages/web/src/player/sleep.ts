// The sleep timer: stops what is playing after a while, or when the episode, film or programme is
// over. In the last minute it says so, and any press of a button means "still here". Stopping it
// gives the provider's stream back, which falling asleep in front of the TV otherwise never does.

import { createStore, useStore } from '../lib/store'
import { epg, findAt } from '../guide/epg'
import { isCouch } from '../input/couch'
import { useNow } from '../lib/hooks'
import { fmtTime } from '@broadcastr/core/lib/util'
import { unlockOrientation } from '../ui/PhoneOrientation'
import { toast } from '../app/state'
import { playingGuide } from './channelGuide'
import { player } from './controller'
import { note } from './note'
import { itemTitle, playerStore } from './state'
import { FADE, WARN, inWords, loudness, timeLeft, type SleepTimer } from './sleepClock'
import { screenDoc } from '../shell/shell'

const MORE = 15
/** A channel's guide is given this long to arrive before doing without it (ms) */
const GUIDE_WAIT = 20_000

interface SleepState {
  timer: SleepTimer | null
  /** Seconds left, in the last minute */
  soon: number | null
  /** It has stopped: the screen stays dark until a button is pressed */
  asleep: { title: string, at: number } | null
}
export const sleepStore = createStore<SleepState>({ timer: null, soon: null, asleep: null })

let ticking: ReturnType<typeof setInterval> | undefined
let noGuideSince = 0

const watchedTime = () => { const p = playerStore.get(); return p.live && p.timeshift ? p.position : 0 }

/** Live TV: the programme being watched */
function programmeNow () {
  const key = playingGuide(playerStore.get())
  return key ? findAt(epg.get(key), watchedTime() || Date.now()) : undefined
}

/** What "the end" means for what is playing, or nothing when there is no telling (a channel without a guide) */
export function endOption (): string | null {
  const { item } = playerStore.get()
  switch (item?.kind) {
    case 'live': { const p = programmeNow(); return p ? `End of this programme (${fmtTime(p.stop)})` : null }
    case 'episode': return 'End of this episode'
    case 'movie': return 'End of this movie'
    case 'recording': return 'End of this recording'
    case 'catchup': return 'End of this programme'
    default: return null
  }
}

export const sleepIn = (minutes: number) => start({ at: Date.now() + minutes * 60_000 })
export const sleepAtEnd = () => start({ end: true })
export function sleepOff () {
  clearInterval(ticking)
  ticking = undefined
  awake(false)
  player.fade(1)
  sleepStore.set({ timer: null, soon: null })
}

function start (timer: SleepTimer) {
  sleepOff()
  noGuideSince = 0
  sleepStore.set({ timer })
  ticking = setInterval(tick, 500)
  tick()
}

function tick () {
  const { item, status } = playerStore.get()
  let { timer } = sleepStore.get()
  if (!timer) return
  if (timer.end && item?.kind === 'live') timer = followProgramme(timer, item.channel.id)
  // (another thing was started since: the end is the end of that)
  else if (timer.programme) { timer = { end: true }; sleepStore.set({ timer }) }
  const left = timeLeft(timer, Date.now(), watchedTime())
  if (left === null) { near(null); return }
  if (left <= 0) { if (item) sleepNow(); else sleepOff(); return }
  // (nothing to warn about while nothing plays, or while somebody has just paused it)
  near(item && left <= WARN && status !== 'paused' ? Math.ceil(left / 1000) : null)
  player.fade(item && left <= FADE ? loudness(left) : 1)
}

/** On live TV "the end" is that of the programme being watched when it was set, or when the channel was changed */
function followProgramme (timer: SleepTimer, channelId: string): SleepTimer {
  if (timer.programme?.channelId === channelId) return timer
  const p = programmeNow()
  let next = timer
  if (p) next = { end: true, programme: { channelId, stop: p.stop } }
  else {
    noGuideSince ||= Date.now()
    if (Date.now() - noGuideSince < GUIDE_WAIT) next = { end: true }
    else {
      next = { at: Date.now() + 60 * 60_000 }
      toast('This channel has no guide to tell when the programme ends. The sleep timer is now 1 hour.')
    }
  }
  if (p) noGuideSince = 0
  sleepStore.set({ timer: next })
  return next
}

function near (soon: number | null) {
  if (soon === sleepStore.get().soon) return
  sleepStore.set({ soon })
  awake(soon !== null)
}

// ---------------------------------------------------------------- "still here"

let listening = false
/** In the last minute any press counts; full screen it does nothing else, as it was probably pressed just for this */
function awake (on: boolean) {
  if (on === listening) return
  listening = on
  const change = on ? window.addEventListener : window.removeEventListener
  change('keydown', onPress, true)
  change('pointerdown', onPress, true)
}

function onPress (e: Event) {
  if (e instanceof KeyboardEvent && ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
  if (playerStore.get().mode === 'full') swallow(e)
  start({ at: Date.now() + MORE * 60_000 })
  note(`Sleep timer: ${MORE} more minutes`, 'clock')
}

/** Keeps a press from doing anything else, with what follows from it: the button being held, the click */
function swallow (e: Event) {
  const stop = (x: Event) => { x.preventDefault(); x.stopImmediatePropagation() }
  stop(e)
  const held = (x: KeyboardEvent) => { if (x.repeat) stop(x) }
  const done = () => {
    window.removeEventListener('keydown', held, true)
    window.removeEventListener('click', stop, true)
    window.removeEventListener('keyup', over, true)
    window.removeEventListener('pointerup', over, true)
  }
  // (the click comes right after the pointer is let go)
  const over = () => setTimeout(done, 50)
  window.addEventListener('keydown', held, true)
  window.addEventListener('click', stop, true)
  window.addEventListener('keyup', over, true)
  window.addEventListener('pointerup', over, true)
}

// ---------------------------------------------------------------- asleep

function sleepNow () {
  const { item, mode } = playerStore.get()
  const dark = mode === 'full' || isCouch()
  player.stop()
  player.setMode('dock')
  sleepOff()
  if (dark && item) sleepStore.set({ asleep: { title: itemTitle(item), at: Date.now() } })
  if (dark) for (const ev of ['keydown', 'pointerdown']) window.addEventListener(ev, wake, true)
}

/** Something is to be played here: the dark screen goes by itself */
export function wakeUp () {
  for (const ev of ['keydown', 'pointerdown']) window.removeEventListener(ev, wake, true)
  sleepStore.set({ asleep: null })
}

function wake (e: Event) {
  wakeUp()
  swallow(e)
  if (screenDoc.fullscreenElement && !isCouch()) screenDoc.exitFullscreen().catch(() => undefined)
  unlockOrientation()
}

// What is playing has run to its end: true when that was the moment to stop, so nothing comes after it
player.whenOver = () => {
  if (!sleepStore.get().timer?.end) return false
  sleepNow()
  return true
}

// ---------------------------------------------------------------- for the controls

/** What the timer is set to, for a button: "Off", "23 min", "At the end" */
export function useSleepLabel (): string | null {
  const timer = useStore(sleepStore, (s) => s.timer)
  // (only to be drawn again now and then: what is left is worked out from the time itself)
  useNow(5000)
  if (!timer) return null
  if (timer.at) return inWords(timer.at - Date.now())
  return timer.programme ? `At ${fmtTime(timer.programme.stop)}` : 'At the end'
}

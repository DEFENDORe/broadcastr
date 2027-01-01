// The TV layout has the whole screen, and keeps it: somebody across the room has no use for a browser's tabs.
//
// A browser gives its full screen only to a press, so it is taken with the first one, and with the next one
// whenever it was lost (Esc, another window). Backing out of a video leaves it alone (player/pictureScreen.ts).
// Two ways out: a controller's Menu button, which is respected until it is pressed again or the layout comes up
// anew, and leaving the layout. Esc is the keyboard's Back, and the browser's key for leaving the full screen:
// where the browser lets a page have it (Chrome and Edge, over https or on the computer itself), it is Back.

import { couchStore, isCouch } from '../input/couch'
import { notForPicture } from '../player/pictureScreen'
import { onScreenChange, screenDoc, shell } from '../shell/shell'

type Keys = { lock?: (keys: string[]) => Promise<void>, unlock?: () => void }
const keyboard = () => (screenDoc.defaultView?.navigator as (Navigator & { keyboard?: Keys }) | undefined)?.keyboard

/** The full screen was taken for the layout, so it goes when the layout is put away by hand */
let taken = false
/** Somebody left it with the button for that: not taken again behind their back */
let letGo = false

/** Esc is ours while the TV layout has the screen, and the browser's again otherwise */
function settleEsc () {
  const keys = keyboard()
  if (isCouch() && screenDoc.fullscreenElement) keys?.lock?.(['Escape']).catch(() => undefined)
  else keys?.unlock?.()
}

function take () {
  if (!isCouch() || letGo || screenDoc.fullscreenElement) return
  // (without a press the browser says no, and some write a warning each time)
  if (navigator.userActivation && !navigator.userActivation.isActive) return
  screenDoc.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(() => { taken = true }, () => undefined)
}

function leave () {
  taken = false
  if (screenDoc.fullscreenElement) screenDoc.exitFullscreen().catch(() => undefined)
}

/** The button for the screen itself: out of the full screen, or into it again */
export function wholeScreen () {
  letGo = !!screenDoc.fullscreenElement
  if (letGo) leave()
  else if (isCouch()) take()
  else screenDoc.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined)
}

/** The TV layout was put away by hand (its key, the setting): the screen it took goes back too */
export function giveBackScreen () {
  if (taken && !isCouch()) leave()
}

/** Once, as the app starts. A TV app has the screen already. */
export function installCouchScreen () {
  if (shell?.tv || !screenDoc.documentElement.requestFullscreen) return () => undefined
  let was = false
  const onLayout = () => {
    const on = isCouch()
    if (on === was) return
    was = on
    letGo = false
    // (a full screen that was the picture's is the layout's now: closing the video keeps it)
    if (on) { if (notForPicture()) taken = true; take() }
    settleEsc()
  }
  // After everybody else has had the press: it may be the one that leaves the layout, or the full screen
  const onPress = (e: Event) => {
    if (e instanceof KeyboardEvent && (e.key === 'Escape' || e.repeat || e.ctrlKey || e.metaKey || e.altKey)) return
    if (isCouch() && !letGo && !screenDoc.fullscreenElement) setTimeout(take)
  }
  window.addEventListener('keydown', onPress, true)
  window.addEventListener('click', onPress, true)
  const stops = [couchStore.subscribe(onLayout), onScreenChange(() => {
    if (!screenDoc.fullscreenElement) taken = false
    settleEsc()
  })]
  onLayout()
  return () => {
    window.removeEventListener('keydown', onPress, true)
    window.removeEventListener('click', onPress, true)
    for (const stop of stops) stop()
  }
}

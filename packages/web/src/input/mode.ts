// Which way the app is being driven right now: a controller, a TV's remote, the keyboard, or a
// mouse or finger.
//
// The highlight (input/highlight.ts) belongs to the first two: it shows once one of them moves the
// focus and goes away as soon as the mouse or a finger is used again (html.keys / html.gamepad).
// A controller also brings up the TV layout (input/couch.ts).
//
// A remote is driven like a controller (html.gamepad as well as html.remote) but has far fewer
// buttons, so what the hints say and a few ways of getting about differ: `useRemote`.

import { createStore, useStore } from '../lib/store'
import { shell } from '../shell/shell'
import { controllerInUse, couchByKeyboard, keyboardInUse } from './couch'
import { wakeHighlight } from './highlight'

const NAV_KEYS = new Set([
  'Tab', 'F6', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End',
])
const root = document.documentElement

/** Is the keyboard or a controller in use (rather than the mouse or a finger)? */
export const keysMode = () => root.classList.contains('keys') || root.classList.contains('gamepad')
/** A controller in particular */
export const padMode = () => root.classList.contains('gamepad')

/** Is it a TV's remote in hand, rather than a controller? (An Android TV app starts out with one) */
const handset = createStore({ remote: shell?.platform === 'android', keyboard: false })
export const remoteMode = () => handset.get().remote
export const useRemote = () => useStore(handset, (s) => s.remote)
/** Is it the keyboard in hand? Then the hints name its keys (ui/ButtonHints.tsx) */
export const useKeyboard = () => useStore(handset, (s) => s.keyboard)
root.classList.toggle('remote', remoteMode())

/** A controller was used, or (`remote`) a TV's remote */
export function usingController (remote = false) {
  root.classList.add('gamepad')
  root.classList.toggle('remote', remote)
  handset.set({ remote, keyboard: false })
  controllerInUse(true)
  wakeHighlight()
}

/** The keyboard is in hand: the highlight shows and the hints name its keys */
export function usingKeyboard () {
  root.classList.add('keys')
  handset.set({ remote: false, keyboard: true })
  wakeHighlight()
}

function usingPointer () {
  root.classList.remove('keys', 'gamepad')
  controllerInUse(false)
}

// A desk gets bumped and a wireless mouse twitches: only a mouse that really travels counts
const TRAVEL = 40
const WITHIN = 400

export function installInputMode () {
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !NAV_KEYS.has(e.key)) return
    root.classList.add('keys')
    wakeHighlight()
    // (a TV app's remote may arrive as these very keys)
    if (shell?.tv) return
    handset.set({ remote: false, keyboard: true })
    // Whoever moves the caret in a box of text is typing, not getting about
    const t = e.target as HTMLElement | null
    const typing = !!t && (t.tagName === 'TEXTAREA' || t.isContentEditable
      || (t instanceof HTMLInputElement && !/^(checkbox|radio|range|button|submit)$/.test(t.type)))
    if (!typing) keyboardInUse()
  }, true)
  // A TV has neither: what looks like a pointer there is the system's own doing
  if (shell?.tv) return
  window.addEventListener('pointerdown', (e) => { if (e.isTrusted) usingPointer() }, true)
  let travelled = 0
  let since = 0
  let x = 0
  let y = 0
  window.addEventListener('pointermove', (e) => {
    if (!e.isTrusted || e.pointerType !== 'mouse') return
    const step = Math.hypot(e.screenX - x, e.screenY - y)
    x = e.screenX
    y = e.screenY
    if (!padMode() && !couchByKeyboard()) return
    if (e.timeStamp - since > WITHIN) {
      since = e.timeStamp
      travelled = 0
      return
    }
    travelled += step
    if (travelled > TRAVEL) usingPointer()
  }, { capture: true, passive: true })
}

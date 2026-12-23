// The TV layout ("couch" in the code): how broadcastr looks and behaves when it is driven with a
// controller from across the room. Bigger and simpler: the side menu and the groups slide in when
// they are wanted, the small print of the toolbars is gone, a line at the bottom says what the
// buttons do, and video plays full screen, beside the guide, or small in the corner.
//
// It comes on by itself with the first press of a controller and goes away when the mouse is used,
// so one person can switch between the two without a setting. A TV app is always in it.
// Settings > General can also keep it on, or off, or have the keyboard's arrows bring it up as a
// controller does. The styles for it are under html.couch.
//
// Nothing here may import the player or the pages: they all ask this file which layout it is.

import { createStore, useStore } from '../lib/store'
import { shell } from '../shell/shell'

/** auto: with a controller. keys: with a controller, or when somebody gets about with the keyboard */
export type CouchChoice = 'auto' | 'keys' | 'on' | 'off'
const KEY = 'bcr.couch'
const CHOICES: CouchChoice[] = ['auto', 'keys', 'on', 'off']
const saved = (): CouchChoice => {
  try {
    const v = localStorage.getItem(KEY) as CouchChoice
    return CHOICES.includes(v) ? v : 'auto'
  } catch {
    return 'auto'
  }
}

/** `on`: the TV layout is showing. `choice`: what was asked for in Settings. */
export const couchStore = createStore<{ on: boolean, choice: CouchChoice }>({ on: false, choice: saved() })
export const isCouch = () => couchStore.get().on
export const useCouch = () => useStore(couchStore, (s) => s.on)

let controller = false
let keyboard = false
/** Asked for with the keyboard's key for it, whatever the setting: until the mouse is used, or the key again */
let asked = false
/** Narrower than this the pages are in their phone layout, which the TV layout is not made for */
const roomy = window.matchMedia('(min-width: 901px)')

function settle () {
  const { choice } = couchStore.get()
  const byHand = choice === 'auto' ? controller : choice === 'keys' && (controller || keyboard)
  const on = roomy.matches && (!!shell?.tv || choice === 'on' || byHand || asked)
  document.documentElement.classList.toggle('couch', on)
  couchStore.set({ on })
  enlarge()
}

// ---- The desktop app: everything larger while the TV layout shows, as tv.html does for a TV app.
// The window is drawn as if it were about this high, which reads from across a room.
const COUCH_HEIGHT = 780
let factor = 1
function enlarge () {
  const zoom = window.broadcastrDesktop?.zoom
  if (!zoom) return
  // (what the window measures without our own zoom)
  const height = window.innerHeight * factor
  const width = window.innerWidth * factor
  const want = couchStore.get().on ? Math.min(2.5, Math.max(1, Math.min(height / COUCH_HEIGHT, width / 1120))) : 1
  if (Math.abs(want - factor) < 0.02) return
  factor = want
  zoom(want)
}
window.addEventListener('resize', enlarge)
// (a zoom outlives a reload: start from a known one)
window.broadcastrDesktop?.zoom?.(1)

export function chooseCouch (choice: CouchChoice) {
  try { localStorage.setItem(KEY, choice) } catch { /* storage off or full */ }
  couchStore.set({ choice })
  settle()
}

/** A controller was used (true), or the mouse (false) */
export function controllerInUse (used: boolean) {
  if (controller === used && (used || !(keyboard || asked))) return
  controller = used
  if (!used) { keyboard = false; asked = false }
  settle()
}

/** Somebody gets about with the keyboard's arrows */
export function keyboardInUse () {
  if (keyboard) return
  keyboard = true
  settle()
}
/** Was it the keyboard that brought the TV layout up? The mouse puts it away then, as after a controller. */
export const couchByKeyboard = () => !controller && (asked || (keyboard && couchStore.get().choice === 'keys'))

/** The keyboard's key for the TV layout: on, or off again. False where there is nothing to switch. */
export function toggleCouch (): boolean {
  if (shell?.tv || !roomy.matches || couchStore.get().choice === 'on') return false
  asked = !couchStore.get().on
  if (!asked) { controller = false; keyboard = false }
  settle()
  return true
}

roomy.addEventListener('change', settle)
settle()

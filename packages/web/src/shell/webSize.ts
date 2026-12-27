// A browser on a computer: its TV layout drawn larger or smaller than the browser would by itself, as a TV app's
// "Size on this screen" does. tv.html does the drawing (the app in a frame, enlarged), so a size that was chosen
// means being shown by that page, and no size means not: this sends the browser from the one to the other. The
// mouse layout is drawn there as the browser draws it; tv.html is told when the TV layout comes and goes.
// With nothing chosen, a browser on a large screen whose TV layout was in use is drawn as a TV app is ('tv'): from
// across the room the browser's own size can't be read. That begins with the next start, as it takes the page anew.
// Kept on the device. A TV app has its own setting and is never sent anywhere.

import { couchStore } from '../input/couch'
import { tvScreen } from './shell'

export type WebSize = 'smallest' | 'small' | 'auto' | 'large' | 'largest' | 'tv'
const KEY = 'bcr.web.size'
/** Set once the TV layout was used here on a large screen (index.html and tv.html ask for it too) */
const COUCHED = 'bcr.web.couched'
const SIZES = ['smallest', 'small', 'large', 'largest', 'tv']

export function webSize (): WebSize {
  try {
    const stored = localStorage.getItem(KEY)
    if (!stored && localStorage.getItem(COUCHED)) return 'tv'
    const kept: unknown = JSON.parse(stored || '"auto"')
    return SIZES.includes(kept as string) ? kept as WebSize : 'auto'
  } catch { return 'auto' }
}

/** Is there a size to choose here? In a browser, by itself or in tv.html for a size chosen before. */
export function hasWebSize () {
  if (tvScreen) return !!tvScreen.web
  // (not in an app, nor in somebody else's frame; and a phone has its own way of making things larger)
  return window.parent === window && !window.broadcastrHost && matchMedia('(hover: hover) and (pointer: fine)').matches
}

/**
 * To the page that draws the size that is chosen, if this isn't it. True: the browser is on its way there, and
 * there is no use in starting anything here.
 */
function toSizedPage (): boolean {
  if (!hasWebSize()) return false
  const sized = webSize() !== 'auto'
  try {
    if (sized && window.parent === window) { location.replace('tv.html'); return true }
    if (!sized && tvScreen?.web) { window.parent.location.replace('./'); return true }
  } catch { /* a browser that won't: the app is as it was */ }
  return false
}

export function chooseWebSize (size: WebSize) {
  try { localStorage.setItem(KEY, JSON.stringify(size)) } catch { return }
  // (from one size to another the page stays, and what plays goes on)
  if (!toSizedPage()) tvScreen?.fit()
}

/** Tells tv.html when the TV layout is on, from now on: only that is drawn the size that was chosen */
export function followLayout () {
  const screen = tvScreen
  if (!screen?.web) {
    if (!hasWebSize() || window.screen.width < 1900 || window.screen.height < 1000) return
    const note = () => {
      try {
        if (couchStore.get().on && !localStorage.getItem(KEY)) localStorage.setItem(COUCHED, '1')
      } catch { /* not kept: as the browser draws it */ }
    }
    note()
    couchStore.subscribe(note)
    return
  }
  const say = () => {
    const on = couchStore.get().on
    if (screen.couch === on) return
    screen.couch = on
    screen.fit()
  }
  say()
  couchStore.subscribe(say)
}

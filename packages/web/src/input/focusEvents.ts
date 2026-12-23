// Telling the page where the focus went when the browser doesn't.
//
// A browser only announces that the focus has moved (focusin, focusout, React's onFocus) while the
// page has the system's own focus. In a console's app it can start, or come back, without it, and
// the controller is read all the same: the highlight then moved, but nothing that waits for those
// events did. The groups stayed off screen while you were choosing from them.
//
// So while the page is without it, we look where the focus is and announce it ourselves. The app
// around the page is asked for the real thing as well (shell.takeFocus), but nothing depends on it.

import { shell } from '../shell/shell'

/** The last control the page was told about */
let told: Element | null = null

const announce = (type: string, on: Element, other: Element | null) =>
  on.dispatchEvent(new FocusEvent(type, { bubbles: true, composed: true, relatedTarget: other }))

/** Once per frame while a controller is in use: costs nothing when the browser does its part */
export function followFocus () {
  if (document.hasFocus()) return
  const at = document.activeElement === document.body ? null : document.activeElement
  if (at === told) return
  const from = told
  told = at
  if (from?.isConnected) announce('focusout', from, at)
  if (at) announce('focusin', at, from)
}

/** Asked for at most this often (ms) */
const ASK_EVERY = 3000
let asked = -Infinity

/** On a press: if the page hasn't the system's focus, ask the app around it for that */
export function askForFocus () {
  if (document.hasFocus() || performance.now() - asked < ASK_EVERY) return
  asked = performance.now()
  shell?.takeFocus?.()
}

document.addEventListener('focusin', (e) => { if (e.isTrusted) told = e.target as Element })
document.addEventListener('focusout', (e) => { if (e.isTrusted) told = null })

// Whose the browser's full screen is. The player asks for it when a picture is made full screen, and leaves it
// when the picture is made small again: but only if it was the player that asked. A window that was over the
// whole screen already (the TV layout's, app/couchScreen.ts, or a browser that was put there) stays that way, or
// backing out of a video with a controller dropped the whole app back into a window.

import { isCouch } from '../input/couch'
import { onScreenChange, screenDoc } from '../shell/shell'

let forPicture = false

/** The picture is to fill the screen: the browser's full screen too, unless the window has it already */
export function fillScreen (then?: () => void) {
  if (screenDoc.fullscreenElement) return
  screenDoc.documentElement.requestFullscreen?.({ navigationUI: 'hide' })
    .then(() => { forPicture = !isCouch(); then?.() }, () => undefined)
}

/** The full screen is the whole app's from now on (app/couchScreen.ts). True when it had been the picture's */
export function notForPicture () {
  const was = forPicture
  forPicture = false
  return was
}

/** The picture is small again: out of the browser's full screen if that was for the picture (`whatever`: anyway) */
export function leaveScreen (whatever = false) {
  if ((forPicture || whatever) && screenDoc.fullscreenElement) screenDoc.exitFullscreen().catch(() => undefined)
  forPicture = false
}

if (typeof document !== 'undefined') onScreenChange(() => { if (!screenDoc.fullscreenElement) forPicture = false })

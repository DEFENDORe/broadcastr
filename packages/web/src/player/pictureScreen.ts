// Whose the browser's full screen is. The player asks for it when a picture is made full screen, and leaves it
// when the picture is made small again: but only if it was the player that asked. A window that was over the
// whole screen already (F in the TV layout, or a browser that was put there) stays that way, or backing out of a
// video with a controller dropped the whole app back into a window.

let forPicture = false

/** The picture is to fill the screen: the browser's full screen too, unless the window has it already */
export function fillScreen (then?: () => void) {
  if (document.fullscreenElement) return
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })
    .then(() => { forPicture = true; then?.() }, () => undefined)
}

/** The picture is small again: out of the browser's full screen if that was for the picture (`whatever`: anyway) */
export function leaveScreen (whatever = false) {
  if ((forPicture || whatever) && document.fullscreenElement) document.exitFullscreen().catch(() => undefined)
  forPicture = false
}

if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) forPicture = false })
}

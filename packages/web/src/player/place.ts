// Where the one <video> is in the page: moved into whichever player is shown, and kept off screen in between, so it
// carries on playing.

let park: HTMLDivElement | null = null
/** Off-screen holder that keeps the video in the document between frames, so it keeps playing. */
export function parking () {
  if (!park) {
    park = document.createElement('div')
    park.className = 'video-parking'
    park.setAttribute('aria-hidden', 'true')
    document.body.appendChild(park)
  }
  return park
}

type MovableParent = HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void }
/**
 * Puts the video first in `parent`. Where the browser can move an element without taking it out of
 * the page (moveBefore: Chromium, so the desktop app too), the video carries on untouched: no pause,
 * no dropped frames, no picture rebuilt. Elsewhere it is taken out and put back, and the caller
 * starts it again.
 */
export function placeVideo (parent: MovableParent, v: HTMLVideoElement) {
  if (v.parentNode === parent && parent.firstChild === v) return
  if (parent.moveBefore && v.isConnected && parent.isConnected) {
    try { parent.moveBefore(v, parent.firstChild); return } catch { /* not movable this time: the usual way */ }
  }
  parent.prepend(v)
}

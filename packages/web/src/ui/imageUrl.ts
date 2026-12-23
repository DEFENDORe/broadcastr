// Logos and posters load through the server: cached on its disk, no mixed-content or hotlink
// problems, fast on the LAN, and made no larger than they are shown (server/src/http/shrink.ts), so
// a console or a phone doesn't have to unpack a poster made for a billboard.

import { tvScreen } from '../shell/shell'
import { isLight, lightStore } from '../lib/light'

/** The widths the server makes */
const WIDTHS = [160, 320, 480, 800, 1280]

/**
 * How many of the screen's pixels one of the page's is (a TV app draws the page enlarged). Beyond two nobody
 * sees it. A light device gets them as if it had one each: a quarter of the memory.
 */
let sharp = 1
const look = () => {
  const has = tvScreen ? tvScreen.screen().width / window.innerWidth : window.devicePixelRatio
  sharp = isLight() ? 1 : Math.min(2, has || 1)
}
look()
window.addEventListener('resize', look)
lightStore.subscribe(look)

/** `width`: how wide it is shown, about, in the page's pixels. Left out: as it is. */
export function imageUrl (src: string, width?: number) {
  if (!src) return src
  const far = /^https?:\/\//i.test(src)
  // (pictures of your own library already have an address on the server)
  if (!far && !/^\/api\/(libimg|srvimg)\?/.test(src)) return src
  const url = far ? '/api/img?u=' + encodeURIComponent(src) : src
  const w = width && (WIDTHS.find((x) => x >= width * sharp) ?? WIDTHS[WIDTHS.length - 1])
  return w ? `${url}&w=${w}` : url
}

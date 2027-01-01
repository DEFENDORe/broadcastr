// The video libraries are large (~600 KB), so they load on demand (and are preloaded when
// the browser is idle) instead of delaying the first paint of the app.
import { nativeHlsOnly } from './engines'
import { startThread } from './tsThread'
import type HlsType from 'hls.js'
import type MpegtsType from 'mpegts.js'

let hlsP: Promise<typeof HlsType> | null = null
let mpegtsP: Promise<typeof MpegtsType> | null = null

// (one that didn't load is asked for again the next time: remembered, no channel played until the page was reloaded)
export const loadHls = () => (hlsP ??= import('hls.js').then((m) => m.default)
  .catch((e) => { hlsP = null; throw e }))
/** mpegts.js, and the thread it unpacks a channel on */
export const loadMpegts = () => (mpegtsP ??= Promise.all([import('mpegts.js'), startThread()])
  .then(([m]) => (m as any).default ?? m)
  .catch((e) => { mpegtsP = null; throw e }))

export function preloadPlayers () {
  const idle = (window as any).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1500))
  // (an iPhone plays with neither)
  if (nativeHlsOnly()) return
  idle(() => {
    for (const load of [loadMpegts, loadHls]) load().catch(() => undefined)
    // Chrome starts what plays sound only with the first video, and that one waited more than half a second for it.
    // Asked which loudspeakers there are, it starts that now: nothing is opened by it, nor anybody asked for anything.
    // (Only where it can be asked, on https and the server's own computer. Chrome alone has this `userAgentData`.)
    if ('userAgentData' in navigator) navigator.mediaDevices?.enumerateDevices().catch(() => undefined)
  })
}

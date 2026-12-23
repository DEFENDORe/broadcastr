// The video libraries are large (~600 KB), so they load on demand (and are preloaded when
// the browser is idle) instead of delaying the first paint of the app.
import { nativeHlsOnly } from './engines'
import type HlsType from 'hls.js'
import type MpegtsType from 'mpegts.js'

let hlsP: Promise<typeof HlsType> | null = null
let mpegtsP: Promise<typeof MpegtsType> | null = null

// (one that didn't load is asked for again the next time: remembered, no channel played until the page was reloaded)
export const loadHls = () => (hlsP ??= import('hls.js').then((m) => m.default)
  .catch((e) => { hlsP = null; throw e }))
export const loadMpegts = () => (mpegtsP ??= import('mpegts.js').then((m) => (m as any).default ?? m)
  .catch((e) => { mpegtsP = null; throw e }))

export function preloadPlayers () {
  const idle = (window as any).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1500))
  // (an iPhone plays with neither)
  if (nativeHlsOnly()) return
  idle(() => { for (const load of [loadMpegts, loadHls]) load().catch(() => undefined) })
}

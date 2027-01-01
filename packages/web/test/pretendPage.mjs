// A page without a browser, for tests of the player itself (src/player/controller.ts): one pretend video element, a
// server that answers what the test says, and the real code of everything in between.

import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

class Video extends EventTarget {
  paused = true
  ended = false
  muted = false
  volume = 1
  readyState = 0
  videoWidth = 0
  videoHeight = 0
  error = null
  duration = NaN
  seeking = false
  playbackRate = 1
  textTracks = []
  currentTime = 0
  ranges = []
  src = ''
  get buffered () {
    const r = this.ranges
    return { length: r.length, start: (i) => r[i][0], end: (i) => r[i][1] }
  }
  get seekable () { return this.buffered }
  removeAttribute () { this.src = '' }
  load () { this.currentTime = 0; this.ranges = []; this.readyState = 0; this.paused = true }
  pause () { this.paused = true }
  /** `page.quietOnly`: the browser plays nothing with sound before a click */
  async play () {
    if (page.quietOnly && !this.muted) throw new DOMException('no', 'NotAllowedError')
    this.paused = false
  }
  canPlayType () { return '' }
  querySelectorAll () { return [] }
  appendChild () {}
  closest () { return null }
}

const thing = () => ({
  style: {}, dataset: {}, classList: { add () {}, remove () {}, toggle () {} }, appendChild () {}, setAttribute () {},
  querySelectorAll: () => [], addEventListener () {}, getContext: () => null,
})
const kept = new Map()
const storage = {
  getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k),
}
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

/** What the test sets: how the server answers, and what the browser allows */
export const page = { answer: async () => ({}), quietOnly: false }

const window = new EventTarget()
const document = Object.assign(new EventTarget(), {
  createElement: (tag) => (tag === 'video' ? new Video() : thing()),
  querySelector: () => null, querySelectorAll: () => [],
  body: thing(), documentElement: thing(), visibilityState: 'visible', hidden: false, pictureInPictureElement: null,
  exitPictureInPicture: async () => { document.pictureInPictureElement = null },
})
define('window', window)
define('document', document)
define('localStorage', storage)
define('sessionStorage', storage)
define('location', { href: 'http://x.test/', search: '', hash: '', origin: 'http://x.test', pathname: '/' })
define('navigator', {
  userAgent: 'Chrome', platform: 'x', maxTouchPoints: 0, hardwareConcurrency: 16, getGamepads: () => [],
  userActivation: { hasBeenActive: true },
})
define('matchMedia', () => ({ matches: false, addEventListener () {}, removeEventListener () {} }))
define('screen', { width: 1, height: 1 })
define('history', { state: null, replaceState () {}, pushState () {} })
define('addEventListener', window.addEventListener.bind(window))
define('requestAnimationFrame', (fn) => setTimeout(fn, 16))
define('cancelAnimationFrame', (n) => clearTimeout(n))
define('HTMLElement', class {})
define('ResizeObserver', class { observe () {} disconnect () {} })
define('MutationObserver', class { observe () {} disconnect () {} })
define('fetch', async (url, init = {}) => {
  if (init.signal?.aborted) throw new DOMException('given up', 'AbortError')
  const answer = await page.answer(String(url), init.body && JSON.parse(init.body))
  const { status = 200, ...rest } = answer
  return new Response(JSON.stringify(Array.isArray(answer) ? answer : rest), { status, headers: { 'content-type': 'application/json' } })
})
const same = [
  'document', 'location', 'localStorage', 'sessionStorage', 'navigator', 'matchMedia', 'screen', 'history',
]
for (const k of same) window[k] = globalThis[k]
Object.assign(window, { window, parent: window, top: window, MediaSource: class { static isTypeSupported () { return true } } })

/** The library that plays: nothing comes of it, a test says itself what the video does */
const LIBRARY = `class Player { on () {} attachMediaElement () {} load () {} unload () {} detachMediaElement () {}
    destroy () {} pause () {} }
  export default { createPlayer: () => new Player(), Events: {}, ErrorTypes: {}, BaseLoader: class {}, LoaderStatus: {},
    LoaderErrors: {} }`

/** What these lines export, from the real code (paths are from src/) */
export async function load (lines) {
  const built = await esbuild.build({
    stdin: { contents: lines, resolveDir: fileURLToPath(new URL('../src', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'library',
      setup (b) {
        b.onResolve({ filter: /^(mpegts|hls)\.js$/ }, (a) => ({ path: a.path, namespace: 'library' }))
        b.onLoad({ filter: /.*/, namespace: 'library' }, () => ({ contents: LIBRARY }))
      },
    }],
  })
  return import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'))
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms))

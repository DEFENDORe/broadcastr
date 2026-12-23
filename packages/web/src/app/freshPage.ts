// A page that stays open for days (a TV, a tab on the computer) goes on running the version it was
// opened with. When the server has been updated since, the page starts again by itself: not while
// something plays or somebody is using it, so it is never noticed.

import { playerStore } from '../player/state'

/** Nobody has touched anything for this long (ms) */
const QUIET = 2 * 60_000
const DONE = 'bcr.refreshedTo'

let newBuild = ''
let touched = performance.now()
let timer: ReturnType<typeof setInterval> | undefined

/** `now` and `last touched`, whether something is playing or being typed: may the page start again? */
const mayRefresh = (s: { quietFor: number, playing: boolean, busy: boolean }) =>
  s.quietFor >= QUIET && !s.playing && !s.busy

function look () {
  // (an open dialog may have something in it that isn't saved)
  const busy = !!document.querySelector('[data-nav-scope]')
    || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')
  if (!mayRefresh({ quietFor: performance.now() - touched, playing: !!playerStore.get().item, busy })) return
  clearInterval(timer)
  try { sessionStorage.setItem(DONE, newBuild) } catch { return }
  location.reload()
}

/** This page is older than what the server has now: what it hasn't loaded yet may be gone */
export const outdated = () => newBuild !== ''

/** The server says which build it serves */
export function servedBuild (build: string | undefined) {
  if (!build || build === __BUILD_ID__ || timer) return
  // Started again for it already, and still the old one (something in between keeps a copy): leave it
  try { if (sessionStorage.getItem(DONE) === build) return } catch { return }
  newBuild = build
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, () => { touched = performance.now() }, { passive: true, capture: true })
  }
  touched = performance.now()
  timer = setInterval(look, 15_000)
}

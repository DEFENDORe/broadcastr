// The app's steps in the browser's history (src/app/steps.ts): Back leaves the full-screen picture and not the page
// behind it, however the picture was left, with no press that does nothing and no page lost. The history is a pretend
// one that, like a browser's, goes back only a moment after it was asked.
//   node --test packages/web/test/nav.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/app/steps.ts', import.meta.url))], bundle: true, write: false, format: 'esm',
})
const { Steps } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

const page = (view, more = {}) => ({ view, detail: null, dialog: null, ...more })

function rig (opts = {}) {
  const entries = opts.entries ?? [null]
  let at = opts.at ?? entries.length - 1
  let queue = []
  const r = { entries, at: () => at, shown: page('home'), full: false, who: opts.who ?? 'anna', gone: false, left: 0 }
  const go = (by) => {
    if (at + by < 0) { r.gone = true; return }
    if (at + by >= entries.length) return
    at += by
    r.steps.popped(structuredClone(entries[at]))
  }
  const history = {
    get state () { return structuredClone(entries[at]) },
    pushState (s) { entries.splice(++at, Infinity, structuredClone(s)) },
    replaceState (s) { entries[at] = structuredClone(s) },
    back () { if (!opts.stuck) queue.push({ fn: () => go(-1), ms: 5 }) },
  }
  r.steps = new Steps({
    history,
    show: (s) => { r.shown = s },
    full: () => r.full,
    leaveFull: () => { r.left++; r.setFull(false) },
    who: () => r.who,
    bare: (s) => page(s.view),
    closed: (s) => ({ ...s, dialog: null }),
    same: (a, b) => a.view === b.view && a.detail?.id === b.detail?.id && !a.dialog && !b.dialog,
    load: opts.load ?? 'first',
    steps: !opts.tv,
    later: (fn, ms) => queue.push({ fn, ms }),
  }, r.shown)
  r.setFull = (on) => { if (r.full !== on) { r.full = on; r.steps.changed() } }
  /** Until nothing is on its way any more. `most`: only what happens within so many ms */
  r.settle = (most = Infinity) => {
    for (let n = 0; queue.length; n++) {
      assert.ok(n < 60, 'it never comes to rest')
      const next = queue.reduce((a, b) => (b.ms < a.ms ? b : a))
      if (next.ms > most) return
      queue = queue.filter((x) => x !== next)
      next.fn()
    }
  }
  /** The phone's Back button */
  r.press = () => { go(-1); r.settle() }
  /** B, Esc or the page's own Back button (goBack in nav.ts) */
  r.inApp = () => {
    if (r.full) { r.setFull(false); return true }
    return r.steps.back()
  }
  r.steps.start(!opts.tv)
  r.settle()
  return r
}
const open = (r, state) => { r.steps.push(state); r.settle() }

test('Back leaves the picture, then the page, then the app', () => {
  const r = rig()
  open(r, page('movies'))
  r.setFull(true)
  r.settle()
  r.press()
  assert.equal(r.full, false)
  assert.equal(r.left, 1)
  assert.equal(r.shown.view, 'movies')
  r.press()
  assert.equal(r.shown.view, 'home')
  assert.equal(r.gone, false)
  r.press()
  assert.equal(r.gone, true, 'nothing was left to go back to, and no press did nothing')
})

test('a film started on the first page: Back does not leave the app with it', () => {
  const r = rig()
  r.setFull(true)
  r.settle()
  r.press()
  assert.equal(r.gone, false)
  assert.equal(r.full, false)
  r.press()
  assert.equal(r.gone, true)
})

test('left by the X, by B, or because it was over: the next Back is for the page', () => {
  const r = rig()
  open(r, page('movies'))
  for (let i = 0; i < 3; i++) {
    r.setFull(true)
    r.settle()
    r.setFull(false)
    r.settle()
  }
  assert.equal(r.shown.view, 'movies')
  assert.equal(r.steps.depth, 1)
  assert.equal(r.left, 0)
  r.press()
  assert.equal(r.shown.view, 'home')
})

test('B twice, faster than the browser goes back', () => {
  const r = rig()
  open(r, page('movies'))
  r.setFull(true)
  r.settle()
  assert.equal(r.inApp(), true)
  r.settle(0)
  assert.equal(r.inApp(), true)
  r.settle()
  assert.equal(r.shown.view, 'home')
  assert.equal(r.inApp(), false)
  assert.equal(r.gone, false)
})

test('Back pressed twice at once one page deep stays in the app', () => {
  const r = rig()
  open(r, page('movies'))
  assert.equal(r.steps.back(), true)
  assert.equal(r.steps.back(), false)
  r.settle()
  assert.equal(r.shown.view, 'home')
  assert.equal(r.gone, false)
})

test('three pages deep, two quick presses are two pages', () => {
  const r = rig()
  for (const v of ['movies', 'series', 'search']) open(r, page(v))
  r.steps.back()
  r.steps.back()
  assert.equal(r.steps.depth, 1)
  r.settle()
  assert.equal(r.shown.view, 'movies')
})

test('the next episode stays full screen, also when the player lets go for a moment', () => {
  const r = rig()
  r.setFull(true)
  r.settle()
  const had = r.entries.length
  r.setFull(false)
  r.setFull(true)
  r.settle()
  assert.equal(r.entries.length, had)
  // …and for longer than that: on the way out it is full screen again
  r.setFull(false)
  r.settle(0)
  r.setFull(true)
  r.settle()
  assert.equal(r.full, true)
  assert.equal(r.left, 0, 'the new one is not taken off the screen')
  r.press()
  assert.equal(r.full, false)
  assert.equal(r.gone, false)
})

test('out of the picture and to another page at once', () => {
  const r = rig()
  r.setFull(true)
  r.settle()
  r.setFull(false)
  open(r, page('search'))
  assert.equal(r.shown.view, 'search')
  r.press()
  assert.equal(r.shown.view, 'home')
  // …also when the way out has begun already
  r.setFull(true)
  r.settle()
  r.setFull(false)
  r.settle(0)
  open(r, page('search'))
  assert.equal(r.shown.view, 'search')
  assert.equal(r.steps.depth, 1)
  r.press()
  assert.equal(r.shown.view, 'home')
  r.press()
  assert.equal(r.gone, true)
})

test('another page while the picture stays full screen: Back leaves the picture first', () => {
  const r = rig()
  r.setFull(true)
  r.settle()
  open(r, page('live'))
  assert.equal(r.full, true)
  r.press()
  assert.equal(r.full, false)
  assert.equal(r.shown.view, 'live')
  r.press()
  assert.equal(r.shown.view, 'home')
})

test('a dialog over the picture closes to the picture', () => {
  const r = rig()
  r.setFull(true)
  r.settle()
  open(r, page('home', { dialog: { kind: 'remote' } }))
  r.press()
  assert.equal(r.shown.dialog, null)
  assert.equal(r.full, true)
  r.press()
  assert.equal(r.full, false)
  assert.equal(r.gone, false)
})

test('the film ends under a dialog: closing that leads to the page', () => {
  const r = rig()
  open(r, page('movies'))
  r.setFull(true)
  r.settle()
  open(r, page('movies', { dialog: { kind: 'remote' } }))
  r.setFull(false)
  r.settle()
  assert.ok(r.shown.dialog)
  r.press()
  assert.equal(r.shown.dialog, null)
  r.press()
  assert.equal(r.shown.view, 'home')
})

test('Watch in a dialog: it closes, and the picture that began meanwhile stays', () => {
  const r = rig()
  open(r, page('home', { dialog: { kind: 'programme' } }))
  r.steps.back()
  r.setFull(true)
  r.settle()
  assert.equal(r.full, true)
  assert.equal(r.shown.dialog, null)
  r.press()
  assert.equal(r.full, false)
  r.press()
  assert.equal(r.gone, true)
})

test('a dialog closed on the way to another page, or to the one it was on', () => {
  const r = rig()
  open(r, page('home', { dialog: { kind: 'programme' } }))
  r.steps.back()
  open(r, page('movies'))
  assert.equal(r.shown.view, 'movies')
  r.press()
  assert.equal(r.shown.view, 'home')
  assert.equal(r.shown.dialog, null)
  open(r, page('home', { dialog: { kind: 'programme' } }))
  r.steps.back()
  open(r, page('home'))
  r.press()
  assert.equal(r.gone, true)
})

test('loaded anew while full screen: the page is there, and no press does nothing', () => {
  const a = rig()
  open(a, page('movies', { detail: { kind: 'movie', id: 'm1' } }))
  a.setFull(true)
  a.settle()
  const b = rig({ entries: a.entries, at: a.at(), load: 'second' })
  assert.equal(b.shown.detail.id, 'm1')
  b.press()
  assert.equal(b.shown.view, 'home')
  b.press()
  assert.equal(b.gone, true)
})

test('loaded anew with a dialog open, whose contents have gone', () => {
  const a = rig()
  open(a, page('movies'))
  open(a, page('movies', { dialog: { kind: 'programme' } }))
  const b = rig({ entries: a.entries, at: a.at(), load: 'second' })
  assert.equal(b.shown.view, 'movies')
  assert.equal(b.shown.dialog, null)
  b.press()
  assert.equal(b.shown.view, 'home')
})

test("another profile doesn't see what the last one had open", () => {
  const a = rig()
  open(a, page('movies', { detail: { kind: 'movie', id: 'm1' } }))
  open(a, page('series', { detail: { kind: 'series', id: 's1' } }))
  const b = rig({ entries: a.entries, at: a.at(), load: 'second', who: 'kid' })
  b.steps.signedIn('kid')
  assert.equal(b.shown.detail, null)
  b.press()
  assert.equal(b.shown.view, 'movies')
  assert.equal(b.shown.detail, null)
})

test('a TV app has no step for the picture, and starts afresh', () => {
  const r = rig({ tv: true })
  open(r, page('movies'))
  const had = r.entries.length
  r.setFull(true)
  r.settle()
  assert.equal(r.entries.length, had)
  r.inApp()
  r.settle()
  assert.equal(r.shown.view, 'movies')
  assert.equal(r.steps.back(), true)
  r.settle()
  assert.equal(r.shown.view, 'home')
  const again = rig({ tv: true, entries: r.entries, at: r.at(), load: 'second' })
  assert.equal(again.steps.back(), false)
})

test('a browser that never says it went back does not hold everything up', () => {
  const r = rig({ stuck: true })
  open(r, page('movies'))
  r.setFull(true)
  r.settle()
  r.setFull(false)
  r.settle()
  open(r, page('series'))
  assert.equal(r.shown.view, 'series')
})

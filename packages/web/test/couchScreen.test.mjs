// The TV layout has the whole screen and keeps it (src/app/couchScreen.ts), on a pretend page.

import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
class KeyboardEvent extends Event {
  constructor (type, init = {}) { super(type, init); this.key = init.key; this.repeat = !!init.repeat }
}
const window = new EventTarget()
const document = Object.assign(new EventTarget(), { fullscreenElement: null })
const full = (el) => { document.fullscreenElement = el; document.dispatchEvent(new Event('fullscreenchange')) }
document.documentElement = { classList: { toggle () {} }, requestFullscreen: async () => full(document.documentElement) }
document.exitFullscreen = async () => full(null)
document.defaultView = window
let esc = false
const navigator = {
  userActivation: { isActive: false },
  keyboard: { lock: async () => { esc = true }, unlock: () => { esc = false } },
}
window.navigator = navigator
window.parent = window
window.matchMedia = () => ({ matches: true, addEventListener () {} })
define('window', window)
define('document', document)
define('navigator', navigator)
define('KeyboardEvent', KeyboardEvent)
define('localStorage', { getItem: () => null, setItem () {} })

const src = (p) => JSON.stringify(fileURLToPath(new URL('../src/' + p, import.meta.url)))
const built = await esbuild.build({
  stdin: {
    contents: `export * from ${src('app/couchScreen.ts')}
      export * from ${src('input/couch.ts')}
      export * from ${src('player/pictureScreen.ts')}`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true,
  write: false,
  format: 'esm',
  jsx: 'automatic',
})
const app = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
app.installCouchScreen()

const isFull = () => !!document.fullscreenElement
const settled = () => new Promise((r) => setTimeout(r, 5))
/** A press: the browser allows a full screen for a moment after it */
const press = async (key, then) => {
  navigator.userActivation.isActive = key !== 'Escape'
  window.dispatchEvent(new KeyboardEvent('keydown', { key }))
  then?.()
  await settled()
  navigator.userActivation.isActive = false
}

beforeEach(async () => {
  app.controllerInUse(false)
  full(null)
  await settled()
})

test('the first press takes the screen, and one that lost it takes it again', async () => {
  await press('ArrowDown')
  assert.ok(!isFull(), 'not outside the TV layout')
  await press('ArrowDown', () => app.controllerInUse(true))
  assert.ok(isFull())
  assert.ok(esc, 'Esc is Back')
  full(null)
  assert.ok(!esc)
  await press('Escape')
  assert.ok(!isFull(), 'the press that left it does not take it back')
  await press('ArrowDown')
  assert.ok(isFull())
})

test('without a press nothing is asked of the browser', async () => {
  app.controllerInUse(true)
  await settled()
  assert.ok(!isFull())
})

test('closing a video keeps the screen, also one that was full screen before the layout came', async () => {
  app.fillScreen()
  await settled()
  await press('ArrowDown', () => app.controllerInUse(true))
  app.leaveScreen()
  await settled()
  assert.ok(isFull())
})

test('outside the TV layout a video gives the screen back', async () => {
  app.fillScreen()
  await settled()
  assert.ok(isFull())
  app.leaveScreen()
  await settled()
  assert.ok(!isFull())
})

test('the Menu button lets go of it until it is pressed again', async () => {
  await press('ArrowDown', () => app.controllerInUse(true))
  await press('ZoomToggle', () => app.wholeScreen())
  assert.ok(!isFull())
  await press('ArrowDown')
  assert.ok(!isFull())
  await press('ZoomToggle', () => app.wholeScreen())
  assert.ok(isFull())
})

test('putting the layout away with its key gives the screen back; the mouse leaves it', async () => {
  await press('t', () => app.toggleCouch())
  assert.ok(isFull())
  await press('t', () => { app.toggleCouch(); app.giveBackScreen() })
  assert.ok(!isFull())
  await press('ArrowDown', () => app.controllerInUse(true))
  app.controllerInUse(false)
  await settled()
  assert.ok(isFull())
  assert.ok(!esc, 'Esc is the browser’s again')
})

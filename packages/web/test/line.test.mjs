// The connection for the server's events (backend/line.ts): back in the app it is there at once, a line that died
// without a word is noticed, and nobody is told of a break of a moment.
//   node --test packages/web/test/line.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/backend/line.ts', import.meta.url))], bundle: true, write: false, format: 'esm',
})
const { serverLine } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

function rig (t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const calls = []
  globalThis.EventSource = class {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSED = 2
    readyState = 0
    constructor () { calls.push(this) }
    close () { this.readyState = 2 }
    up () { this.readyState = 1; this.onopen() }
    down (state = 0) { this.readyState = state; this.onerror() }
  }
  const said = []
  let shown = true
  const line = serverLine('/x', {
    open: (again) => said.push(again ? 'again' : 'first'), message: () => {}, online: (yes) => { shown = yes },
  })
  line.open()
  calls[0].up()
  return { calls, said, line, online: () => shown, tick: (ms) => t.mock.timers.tick(ms) }
}

test('back in the app after the phone cut the connection: called at once, and no red bar', (t) => {
  const { calls, said, line, online, tick } = rig(t)
  calls[0].down()
  tick(6000)
  assert.equal(online(), false, 'it is really gone')
  line.back()
  assert.equal(calls.length, 2)
  assert.equal(online(), true)
  tick(1000)
  calls[1].up()
  tick(30_000)
  assert.equal(online(), true)
  assert.deepEqual(said, ['first', 'again'])
  assert.equal(calls.length, 2)
})

test('still no server: then people are told after a moment', (t) => {
  const { calls, line, online, tick } = rig(t)
  line.back()
  assert.equal(calls.length, 1, 'a connection that is fine is left alone')
  calls[0].down()
  line.back()
  tick(3000)
  assert.equal(online(), true)
  tick(2000)
  assert.equal(online(), false)
})

test('a connection that looks open and has said nothing for long is made anew', (t) => {
  const { calls, line, tick } = rig(t)
  tick(30_000)
  line.back()
  assert.equal(calls.length, 1)
  tick(20_000)
  line.back()
  assert.equal(calls.length, 2)
  assert.equal(calls[0].readyState, 2)
})

test('a browser that gives up, or is stuck calling, is helped', (t) => {
  const { calls, tick } = rig(t)
  calls[0].down(2)
  tick(1000)
  assert.equal(calls.length, 2)
  calls[1].down(2)
  tick(1999)
  assert.equal(calls.length, 2, 'a little later each time')
  tick(1)
  calls[2].down()
  calls[2].down()
  tick(8000)
  assert.equal(calls.length, 4)
  // …also one whose call is neither answered nor refused
  tick(8000)
  assert.equal(calls.length, 5)
  calls[4].up()
  tick(20_000)
  assert.equal(calls.length, 5)
})

test('a line that dies without a word while the page stays on the screen is made anew, and people are told', (t) => {
  const { calls, said, online, tick } = rig(t)
  for (let i = 0; i < 10; i++) { tick(25_000); calls[0].onmessage({ data: '{}' }) }
  assert.equal(calls.length, 1, 'the server says something every 25 s: that is alive')
  tick(56_000)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].readyState, 2)
  tick(4000)
  assert.equal(online(), false)
  calls[1].up()
  assert.equal(online(), true)
  assert.deepEqual(said, ['first', 'again'])
})

// The programmes the pages keep (src/guide/epg.ts): asked for no further ahead than is shown, not more of them kept
// than there is room for, never dropped while they are on the screen, and the same list for as long as nothing in it
// changed (the guide draws a channel again when it is another).
//   node --test packages/web/test/epg.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const stub = {
  '../backend': 'export const backend = { programmes: (...a) => globalThis.ask(...a) }',
  '../app/state': 'export const appStore = { get: () => ({ versions: globalThis.versions }), '
    + 'subscribe: (fn) => { globalThis.changed = fn } }',
  '../lib/light': 'export const isLight = () => globalThis.light',
}
const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/guide/epg.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm',
  plugins: [{
    name: 'stubs',
    setup (b) {
      b.onResolve({ filter: /^\.\./ }, (a) => stub[a.path] ? { path: a.path, namespace: 'stub' } : undefined)
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stub[a.path] }))
    },
  }],
})
const text = built.outputFiles[0].text
let copies = 0
const HOUR = 3600_000

async function rig (t, light = false) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_900_000_000_000 })
  const asked = []
  globalThis.versions = { programmes: 1 }
  globalThis.light = light
  globalThis.requestAnimationFrame = (fn) => setImmediate(fn)
  globalThis.ask = async (keys, from, to) => {
    asked.push({ keys, from, to })
    return Object.fromEntries(keys.map((k) => [k, [{ title: k, start: Date.now() - HOUR, stop: Date.now() + HOUR }]]))
  }
  const { epg, programmeAt } = await import('data:text/javascript,' + encodeURIComponent(text + `\n//${++copies}`))
  const rest = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)) }
  const look = async (from, n) => { for (let i = from; i < from + n; i++) epg.get('k' + i); await rest() }
  const kept = (from, n) => {
    const had = asked.length
    let c = 0
    for (let i = from; i < from + n; i++) if (epg.get('k' + i)) c++
    assert.equal(asked.length, had)
    return c
  }
  return { epg, programmeAt, asked, look, kept, rest, tick: (ms) => t.mock.timers.tick(ms) }
}

test('four days ahead, a few channels at a time', async (t) => {
  const { asked, look } = await rig(t)
  await look(0, 120)
  assert.deepEqual(asked.map((a) => a.keys.length), [50, 50, 20])
  assert.equal(asked[0].to - Date.now(), 4 * 24 * HOUR)
  assert.ok(asked[0].from <= Date.now() - 12 * HOUR, 'the guide goes twelve hours back')
})

test('no more kept than there is room for, those last looked at', async (t) => {
  const { look, kept, tick } = await rig(t)
  for (let i = 0; i < 20; i++) { await look(i * 50, 50); tick(60_000) }
  assert.equal(kept(950, 50), 50)
  assert.equal(kept(0, 1000), 600)
})

test('what is on the screen stays, also on a weak device, but a long run through a list does not pile up', async (t) => {
  const { look, kept, tick } = await rig(t, true)
  await look(0, 200)
  assert.equal(kept(0, 200), 200)
  tick(60_000)
  await look(1000, 1)
  assert.ok(kept(0, 200) <= 150)
  for (let i = 0; i < 40; i++) await look(2000 + i * 50, 50)
  assert.ok(kept(2000, 2000) <= 300)
})

test('the same list until there is news; an old one is shown while it is asked for again', async (t) => {
  const { epg, asked, look, rest, tick } = await rig(t)
  await look(0, 2)
  const was = epg.get('k0')
  await look(2, 1)
  assert.equal(epg.get('k0'), was)
  const had = asked.length
  globalThis.versions = { programmes: 2 }
  globalThis.changed()
  assert.equal(epg.get('k0'), was)
  await rest()
  assert.equal(asked.length, had + 1)
  assert.notEqual(epg.get('k0'), was)
  tick(13 * HOUR)
  epg.get('k0')
  await rest()
  assert.equal(asked.length, had + 2, 'half a day old: asked for again')
})

test('one moment of a channel, however far ahead', async (t) => {
  const { programmeAt, asked } = await rig(t)
  assert.equal((await programmeAt('k7', Date.now())).title, 'k7')
  assert.deepEqual(asked[0], { keys: ['k7'], from: Date.now(), to: Date.now() + 1 })
})

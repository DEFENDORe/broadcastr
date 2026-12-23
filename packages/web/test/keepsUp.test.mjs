// A device that can't keep up with the picture (src/player/keepsUp.ts), and one that is slow at drawing
// (src/lib/slowScreen.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const load = async (file) => {
  const out = await esbuild.build({
    entryPoints: [fileURLToPath(new URL(file, import.meta.url))], bundle: true, format: 'esm', write: false,
  })
  return import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))
}
const { KeepsUp } = await load('../src/player/keepsUp.ts')
const { SlowScreen } = await load('../src/lib/slowScreen.ts')

/** Plays 50 pictures a second for `seconds`, `lost(second)` of them (0 to 1) not shown. When it was too much, or null */
function play (k, seconds, lost, steady = () => true) {
  let total = 0
  let gone = 0
  for (let now = 0; now < seconds * 1000; now += 500) {
    if (k.look({ now, total, lost: gone, steady: steady(now / 1000) })) return now / 1000
    total += 25
    gone += 25 * lost(now / 1000)
  }
  return null
}

test('a device that shows them all, or loses a few, is left alone', () => {
  assert.equal(play(new KeepsUp(), 600, () => 0), null)
  assert.equal(play(new KeepsUp(), 600, () => 0.1), null)
})

test('one that loses a third of them all the while is found out within half a minute or so', () => {
  const at = play(new KeepsUp(), 120, () => 0.33)
  assert.ok(at > 20 && at < 45, `after ${at} s`)
})

test('a hard start and busy moments are no reason', () => {
  assert.equal(play(new KeepsUp(), 300, (s) => (s < 10 ? 0.8 : 0)), null)
  assert.equal(play(new KeepsUp(), 600, (s) => (s % 60 < 15 ? 0.6 : 0)), null)
})

test('what is paused or out of sight in between begins anew', () => {
  assert.equal(play(new KeepsUp(), 300, () => 0.5, (s) => s % 20 > 1), null)
})

const slide = (s, ms, frames = 12) => { for (let i = 0; i < frames; i++) s.frame(ms); return s.end() }

test('a screen that stutters at every slide is slow, one that does now and then is not', () => {
  const slow = new SlowScreen()
  const said = Array.from({ length: 12 }, () => slide(slow, 70))
  assert.equal(said.indexOf(true), 9)
  const fine = new SlowScreen()
  for (let i = 0; i < 200; i++) assert.equal(slide(fine, i % 3 ? 17 : 90), false)
  const thirty = new SlowScreen()
  for (let i = 0; i < 50; i++) assert.equal(slide(thirty, 34), false, 'thirty frames a second are fine')
})

test('one long frame in a slide says nothing', () => {
  const s = new SlowScreen()
  for (let i = 0; i < 50; i++) { s.frame(300); assert.equal(slide(s, 17), false) }
})

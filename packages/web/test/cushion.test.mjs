// When a channel's first picture is shown, and how what is in hand is made up after it (src/player/cushion.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/cushion.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
})
const { SLOWER, mayBegin, stillFilling } =
  await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))

/** A channel that comes as fast as it plays, after `burst` seconds at once. When it begins, and is back at full speed */
function tune (burst, careful = false, pace = 1) {
  let inHand = burst
  let now = 0
  for (; !mayBegin(inHand, now, careful); now += 25) inHand += 0.025 * pace
  const began = now
  let least = inHand
  for (; stillFilling(inHand, now - began, careful); now += 200) {
    inHand += 0.2 * (pace - SLOWER)
    least = Math.min(least, inHand)
  }
  return { began, slowFor: now - began, inHand, least }
}

test('the picture comes at once, and the rest is made up while it plays', () => {
  const t = tune(0)
  assert.ok(t.began <= 275, `began after ${t.began} ms`)
  assert.ok(t.inHand >= 1.5 && t.slowFor < 30_000, `${t.inHand} s in hand after ${t.slowFor} ms`)
  assert.ok(t.least >= 0.24, 'never less in hand than it began with')
})

test('a provider that sends some seconds at once is played at its own speed from the start', () => {
  assert.deepEqual(tune(8), { began: 0, slowFor: 0, inHand: 8, least: 8 })
})

test('a weak device, or two that keep in step, wait for all of it and never play slower', () => {
  const t = tune(0, true)
  assert.ok(t.began >= 1400 && t.slowFor === 0)
})

test('neither goes on for ever when nothing more comes', () => {
  assert.equal(mayBegin(0, 3000, false), true)
  assert.equal(stillFilling(0.3, 40_000, false), false)
})

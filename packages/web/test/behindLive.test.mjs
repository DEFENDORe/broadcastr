// When a channel counts as live, and when as rewound (src/player/behindLive.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/behindLive.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { BehindLive } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

/** Looks twice a second for some seconds, and says what it was at the end */
function rig () {
  const b = new BehindLive()
  let now = 1_700_000_000_000
  const pass = (seconds, behind, paused = false) => {
    let live
    for (let i = 0; i <= seconds * 2; i++, now += 500) live = b.atLive(now, paused, behind)
    return live
  }
  return { b, pass }
}

test('a channel nobody touched is live, also with a dozen seconds in hand or after a few hitches', () => {
  const { pass } = rig()
  assert.equal(pass(10, 12_000), true)
  assert.equal(pass(10, 45_000), true)
})

test('a minute behind is not live, whoever is to blame, and there is a way back', () => {
  const { b, pass } = rig()
  assert.equal(pass(2, 70_000), false)
  b.reset()
  assert.equal(pass(2, 7000), true)
})

test('a step back is rewound at once, and the same step forward is live again', () => {
  const { b, pass } = rig()
  pass(5, 12_000)
  b.moved(-10_000, 22_000)
  assert.equal(pass(0, 22_000), false)
  assert.equal(pass(60, 22_000), false)
  b.moved(10_000, 12_000)
  assert.equal(pass(0, 12_000), true)
})

test('a pause counts once it is longer than a slip', () => {
  const { pass } = rig()
  pass(5, 9000)
  assert.equal(pass(2, 11_000, true), true)
  assert.equal(pass(5, 11_000), true)
  assert.equal(pass(6, 17_000, true), false)
  assert.equal(pass(30, 17_000), false, 'playing on does not make it live again')
})

test('a long pause is counted whole, also when the page was asleep and looked only twice', () => {
  const b = new BehindLive()
  b.atLive(1000, true, 5000)
  assert.equal(b.atLive(31_000, true, 35_000), false)
})

test('the end of the bar is live, however it got behind', () => {
  const { b, pass } = rig()
  pass(40, 45_000, true)
  b.moved(42_000, 3000)
  assert.equal(pass(0, 3000), true)
})

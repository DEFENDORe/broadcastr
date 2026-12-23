// How a controller feels (src/input/feel.ts): the stick, held presses and how far lists scroll.

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/feel.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { stickDir, stickReader, holdEvery, HOLD_AFTER, STICK_HOLD_AFTER, shift } = await import(
  'data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text)
)

test('the stick: a light touch is nothing, a push is one direction', () => {
  assert.equal(stickDir(0.3, -0.4, null), null)
  assert.equal(stickDir(0.1, -0.9, null), 'ArrowUp')
  assert.equal(stickDir(0.1, 0.9, null), 'ArrowDown')
  assert.equal(stickDir(-0.8, 0.2, null), 'ArrowLeft')
  assert.equal(stickDir(0.8, 0.2, null), 'ArrowRight')
})

test('the stick does not flicker: it lets go later than it starts, and keeps its direction', () => {
  // Easing off a little is still going; nearly back is not
  assert.equal(stickDir(0, 0.45, 'ArrowDown'), 'ArrowDown')
  assert.equal(stickDir(0, 0.45, null), null)
  assert.equal(stickDir(0, 0.3, 'ArrowDown'), null)
  // A thumb drifting sideways on the way down still means down, until sideways is clearly meant
  assert.equal(stickDir(0.7, 0.6, 'ArrowDown'), 'ArrowDown')
  assert.equal(stickDir(0.9, 0.4, 'ArrowDown'), 'ArrowRight')
  assert.equal(stickDir(0.6, 0.7, 'ArrowRight'), 'ArrowRight')
  // Straight over to the other side turns round at once
  assert.equal(stickDir(0, -0.9, 'ArrowDown'), 'ArrowUp')
})

/** Directions started by a movement of the stick: [ms, x, y] */
const pushes = (path) => {
  const read = stickReader()
  const began = []
  let was = null
  for (const [t, x, y] of path) {
    const { dir } = read(x, y, t)
    if (dir && dir !== was) began.push(dir)
    was = dir
  }
  return began
}

test('one push of the stick is one step, however it wobbles', () => {
  // Over, back, and springing past the middle to the other side for a moment
  assert.deepEqual(
    pushes([[0, 0, 0.3], [16, 0, 0.9], [150, 0, 1], [166, 0, 0.2], [182, 0, -0.6], [198, 0, -0.2], [214, 0, 0]]),
    ['ArrowDown']
  )
  // So quick that the middle is never seen
  assert.deepEqual(pushes([[0, 0, 1], [100, 0, 1], [116, 0, -0.7], [132, 0, 0]]), ['ArrowDown'])
  // Let go and touching the edge once more on the way
  assert.deepEqual(pushes([[0, 0, 0.8], [100, 0, 0.3], [116, 0, 0.6], [132, 0, 0.1]]), ['ArrowDown'])
  // Coming back at an angle
  assert.deepEqual(pushes([[0, 0.2, 0.9], [100, 0.5, 0.3], [116, 0.4, 0.1], [132, 0, 0]]), ['ArrowDown'])
})

test('the stick still turns round, and taps in a row all count', () => {
  const back = [[0, 0, 1], [100, 0, -0.9], [116, 0, -1], [190, 0, -1], [300, 0, -1]]
  assert.deepEqual(pushes(back), ['ArrowDown', 'ArrowUp'])
  const taps = [0, 200, 400].flatMap((t) => [[t, 0, 0.9], [t + 80, 0, 0.9], [t + 100, 0, 0]])
  assert.deepEqual(pushes(taps), ['ArrowDown', 'ArrowDown', 'ArrowDown'])
  assert.ok(STICK_HOLD_AFTER > HOLD_AFTER)
})

test('holding a direction waits, then speeds up and never slows down', () => {
  assert.ok(HOLD_AFTER >= 250, 'a single press stays a single step')
  let last = Infinity
  for (let held = HOLD_AFTER; held < 6000; held += 50) {
    const every = holdEvery(held)
    assert.ok(every <= last && every >= 40, `${every} ms after ${held} ms`)
    last = every
  }
})

test('a list scrolls only when the item is near an edge, and keeps neighbours in sight', () => {
  // A 60 high item in a 600 high list that keeps 30% clear at either end
  assert.equal(shift(270, 60, 600, 0.3), 0, 'in the middle: stay')
  assert.equal(shift(0, 60, 600, 0.3), -180, 'at the top edge: room above it')
  assert.equal(shift(540, 60, 600, 0.3), 180, 'at the bottom edge: room below it')
  // Once scrolled by that much it is settled: asking again moves nothing
  assert.equal(shift(180, 60, 600, 0.3), 0)
  assert.equal(shift(360, 60, 600, 0.3), 0)
  // Something nearly as tall as the list is centred, not pushed out of it
  assert.equal(shift(0, 500, 600, 0.3), -50)
  assert.equal(shift(50, 500, 600, 0.3), 0)
  // Taller than the list: its start is what has to be seen
  assert.equal(shift(0, 900, 600, 0.3), 0)
})

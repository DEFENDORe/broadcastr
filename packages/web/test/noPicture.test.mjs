// When a repackaged film counts as one this device can't show (src/player/noPicture.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/noPicture.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { whenNoPicture } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

/** A video that reports `what` at these times (s), looked at for a minute: when it was given up, if it was */
function play (t, what, stopAt) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const video = new EventTarget()
  let now = 0
  const never = []
  const stop = whenNoPicture(video, 10_000, () => never.push(now))
  for (; now < 60; now++) {
    if (now === stopAt) stop()
    for (const e of what[now] ?? []) video.dispatchEvent(new Event(e))
    t.mock.timers.tick(1000)
  }
  t.mock.timers.reset()
  return never
}

test('details, and then no picture: it is given up once', (t) => {
  assert.deepEqual(play(t, { 2: ['loadedmetadata'] }), [11])
})

test('a picture settles it, also for every place skipped to later', (t) => {
  assert.deepEqual(play(t, {
    2: ['loadedmetadata', 'loadeddata'],
    // (just as it would have been looked at)
    11: ['emptied', 'loadedmetadata'],
  }), [])
})

test('skipped on before there was a picture, the new place has its own time', (t) => {
  assert.deepEqual(play(t, { 2: ['loadedmetadata'], 9: ['emptied'], 14: ['loadedmetadata', 'loadeddata'] }), [])
  assert.deepEqual(play(t, { 2: ['loadedmetadata'], 9: ['emptied'], 14: ['loadedmetadata'] }), [23])
})

test('nothing is said once something else plays', (t) => {
  assert.deepEqual(play(t, { 2: ['loadedmetadata'] }, 5), [])
})

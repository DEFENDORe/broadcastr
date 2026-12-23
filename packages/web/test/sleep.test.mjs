// The sums of the sleep timer (src/player/sleepClock.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/sleepClock.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { timeLeft, loudness, inWords, FADE } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)
const MIN = 60_000
const now = 1_000_000_000

test('a set time counts down, whatever is playing', () => {
  assert.equal(timeLeft({ at: now + 5 * MIN }, now, 0), 5 * MIN)
  assert.equal(timeLeft({ at: now + 5 * MIN }, now, now - 30 * MIN), 5 * MIN)
})

test('the end of a programme comes later for somebody behind live', () => {
  const t = { end: true, programme: { channelId: 'a', stop: now + 10 * MIN } }
  assert.equal(timeLeft(t, now, 0), 10 * MIN)
  assert.equal(timeLeft(t, now, now - 30 * MIN), 40 * MIN)
  assert.ok(timeLeft(t, now + 11 * MIN, 0) < 0)
})

test('the end of a film is not a matter of time', () => assert.equal(timeLeft({ end: true }, now, 0), null))

test('the sound goes down over the last stretch only', () => {
  assert.equal(loudness(FADE + 1), 1)
  assert.equal(loudness(FADE / 2), 0.5)
  assert.equal(loudness(-5), 0)
})

test('what is left, in words', () => {
  assert.deepEqual([30_000, 15 * MIN, 59.5 * MIN, 90 * MIN, 120 * MIN].map(inWords), [
    'under a minute', '15 min', '1 h', '1 h 30 min', '2 h',
  ])
})

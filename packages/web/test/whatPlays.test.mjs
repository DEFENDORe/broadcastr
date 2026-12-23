// Which programme gets the mark of what is playing (src/player/whatPlays.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/whatPlays.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { whatPlays, playsIn } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

const MIN = 60_000
const now = 1_700_000_040_000
const onNow = { start: now - 10 * MIN, stop: now + 20 * MIN }
const before = { start: now - 40 * MIN, stop: now - 10 * MIN }
const live = { live: true, timeshift: true, atLive: true, position: now - 2000 }
const channel = { kind: 'live', id: 'a' }
const marks = (playing) => [before, onNow].map((p) => playsIn(playing, p, now))

test('live: the programme that is on', () => {
  assert.deepEqual(marks(whatPlays(channel, live)), [false, true])
})

test('live, and it stays right when the next programme begins', () => {
  const playing = whatPlays(channel, live)
  assert.equal(playsIn(playing, onNow, onNow.stop), false)
  assert.equal(playsIn(playing, { start: onNow.stop, stop: onNow.stop + 30 * MIN }, onNow.stop), true)
})

test('rewound into the programme before: that one', () => {
  assert.deepEqual(marks(whatPlays(channel, { ...live, atLive: false, position: now - 15 * MIN })), [true, false])
})

test('an earlier programme from the archive: that one, wherever in it the player is', () => {
  const vod = { live: false, timeshift: false, atLive: true, position: 0 }
  for (const position of [0, 29 * 60]) {
    assert.deepEqual(marks(whatPlays({ kind: 'catchup', id: 'a', ...before }, { ...vod, position })), [true, false])
  }
})

test('the guide has moved it a few minutes since, or the game was given extra time: still that one', () => {
  const picked = { kind: 'catchup', id: 'a', start: before.start - 3 * MIN, stop: before.stop + 20 * MIN }
  assert.deepEqual(marks(whatPlays(picked, { ...live, live: false })), [true, false])
})

test('on another device: its name goes with it', () => {
  assert.equal(whatPlays(channel, live, 'Living Room').device, 'Living Room')
  assert.equal(whatPlays(channel, live).device, undefined)
})

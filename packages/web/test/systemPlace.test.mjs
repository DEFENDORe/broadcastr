// Where the player is, for the system's media controls (src/player/systemPlace.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/systemPlace.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { placeOf, seekTarget } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)
const player = { live: false, timeshift: false, position: 0, duration: 0, bufferStart: 0, liveEdge: 0 }
const film = { ...player, position: 600, duration: 5400 }
const start = 1_700_000_000_000
const recording = { ...player, timeshift: true, bufferStart: start, position: start + 90_000, liveEdge: start + 3_600_000 }

test('a film is told in seconds, as it is', () => {
  assert.deepEqual(placeOf(film), { position: 600, duration: 5400 })
  assert.equal(seekTarget(film, 42), 42)
})

test('what goes by the clock is counted from where it starts, and back', () => {
  assert.deepEqual(placeOf(recording), { position: 90, duration: 3600 })
  assert.equal(seekTarget(recording, 90), start + 90_000)
})

test('live TV has no end, and neither has what is still loading', () => {
  assert.equal(placeOf({ ...recording, live: true }), undefined)
  assert.equal(placeOf(player), undefined)
  assert.equal(placeOf({ ...film, duration: Infinity }), undefined)
  assert.equal(placeOf({ ...film, duration: NaN }), undefined)
})

test('it is never outside of what there is: a browser refuses that', () => {
  assert.equal(placeOf({ ...film, position: 5400.4 }).position, 5400)
  assert.equal(placeOf({ ...recording, position: start - 500 }).position, 0)
})

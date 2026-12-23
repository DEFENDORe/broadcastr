// Where something goes on that stopped by itself (src/player/carryOn.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/carryOn.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { Breaks, ENOUGH, filmFrom, programmeFrom } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

test('a film that stops goes on from the same place, and past it if it stops there again', () => {
  const breaks = new Breaks()
  const places = []
  // (it plays for a moment each time, and stops)
  for (let at = 600, n = 0; n < ENOUGH; n++) places.push(at = filmFrom(at + 0.5, breaks.count(at + 0.5)))
  assert.deepEqual(places, [600.5, 605, 611.5, 620])
  assert.equal(breaks.count(620.5), ENOUGH, 'there is no getting past it')
})

test('stops far apart have nothing to do with each other', () => {
  const breaks = new Breaks()
  for (const at of [10, 400, 800, 1200, 1600, 2000]) assert.equal(breaks.count(at), 0, `at ${at} s`)
  breaks.count(2001)
  breaks.reset()
  assert.equal(breaks.count(2002), 0, 'nor does what was before somebody pressed Play')
})

test('a programme from an archive goes on by the minute', () => {
  const start = 1_700_000_040_000
  const programme = { epgKey: 'x', title: 'The game', start, stop: start + 3600_000 }
  const at = start + 10 * 60_000 + 25_000
  assert.equal(programmeFrom(programme, at, 0), start + 10 * 60_000, 'the minute it was in')
  assert.equal(programmeFrom(programme, at, 2), start + 12 * 60_000)
})

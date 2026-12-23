// How far the seek bar reaches, and what a place on it means (src/player/reach.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/reach.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { reachOf, placeOnBar, archiveJump } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

const MIN = 60_000
const now = 1_700_000_040_000
const start = now - 40 * MIN
const programme = { epgKey: 'x', title: 'The game', start, stop: now + 80 * MIN }
const channel = { id: 'a', name: 'A', archiveDays: 2 }
const idle = { item: null, live: false, timeshift: false, position: 0, duration: 0, bufferStart: 0, liveEdge: 0 }
/** Tuned in ten minutes ago */
const live = {
  ...idle, item: { kind: 'live', channel }, live: true, timeshift: true,
  bufferStart: now - 10 * MIN, position: now - 2000, liveEdge: now,
}
const without = { ...live, item: { kind: 'live', channel: { id: 'b', name: 'B' } } }
const catchup = (from, position) =>
  ({ ...idle, item: { kind: 'catchup', channel, programme, from }, position, duration: 120 * 60 })

test('live with an archive reaches back to the beginning of the programme', () => {
  const r = reachOf(live, programme, now)
  assert.deepEqual([r.min, r.max, r.at, r.kept], [start, now, now - 2000, now - 10 * MIN])
  assert.equal(r.clock, true)
})

test('live without one, or without a guide, reaches as far as it was kept', () => {
  assert.equal(reachOf(without, programme, now).min, now - 10 * MIN)
  assert.equal(reachOf(live, undefined, now).min, now - 10 * MIN)
})

test('kept for longer than the programme: all of it stays in reach', () => {
  const kept = { ...live, bufferStart: start - 20 * MIN }
  assert.equal(reachOf(kept, programme, now).min, start - 20 * MIN)
  assert.deepEqual(placeOnBar(kept, programme, now, start), { seek: start })
})

test("a player that keeps nothing (an iPhone's) has a bar only where there is an archive", () => {
  const phone = { ...live, timeshift: false, bufferStart: 0, liveEdge: 0, position: 0 }
  const r = reachOf(phone, programme, now)
  assert.deepEqual([r.min, r.max, r.at], [start, now, now])
  assert.equal(reachOf({ ...phone, item: without.item }, programme, now), null)
})

test('a place that was kept is jumped to; one before that is played from the archive, by the minute', () => {
  assert.deepEqual(placeOnBar(live, programme, now, now - 5 * MIN), { seek: now - 5 * MIN })
  assert.deepEqual(placeOnBar(live, programme, now, start), {
    play: { kind: 'catchup', channel, programme, from: start },
  })
  assert.equal(placeOnBar(live, programme, now, start + 12.7 * MIN).play.from, start + 12 * MIN)
})

test('just tuned in: the last minute is not asked of the archive', () => {
  const fresh = { ...live, bufferStart: now - 5000 }
  assert.deepEqual(placeOnBar(fresh, programme, now, now - 30_000), { seek: now - 5000 })
  assert.equal(placeOnBar(fresh, programme, now, now - 3 * MIN).play.from, now - 3 * MIN)
})

test('gone back, the bar is the same one: nothing moves when it changes over', () => {
  const r = reachOf(catchup(start + 12 * MIN, 12 * 60), programme, now)
  const was = reachOf(live, programme, now)
  assert.deepEqual([r.min, r.max, r.clock], [was.min, was.max, true])
  assert.equal(r.at, start + 12 * MIN)
  assert.deepEqual(placeOnBar(catchup(start, 0), programme, now, start + 20 * MIN), { seek: 20 * 60 })
})

test('a programme that is over has its whole length, in seconds', () => {
  const later = programme.stop + MIN
  const r = reachOf(catchup(start, 60), programme, later)
  assert.deepEqual([r.min, r.max, r.at, r.clock, r.ms], [0, 120 * 60, 60, false, false])
  assert.deepEqual(placeOnBar(catchup(start, 60), programme, later, 1800), { seek: 1800 })
})

test('films and recordings as they were', () => {
  assert.deepEqual(
    reachOf({ ...idle, item: { kind: 'movie' }, position: 60, duration: 5400 }, undefined, now),
    { min: 0, max: 5400, at: 60, ms: false, clock: false, kept: 0 }
  )
  const rec = { ...idle, item: { kind: 'recording' }, timeshift: true, bufferStart: 0, position: 9000, liveEdge: 60_000 }
  assert.deepEqual(reachOf(rec, undefined, now), { min: 0, max: 60_000, at: 9000, ms: true, clock: false, kept: 0 })
  assert.equal(reachOf({ ...idle, item: { kind: 'movie' } }, undefined, now), null)
})

test('a jump in a programme from an archive, which goes by the minute', () => {
  const at = start + 10 * MIN + 40_000
  assert.equal(archiveJump(programme, at, at + 5 * MIN), start + 15 * MIN)
  assert.equal(archiveJump(programme, at, at - 5 * MIN), start + 5 * MIN)
  // Ten seconds on is still the same minute: the beginning of that would be a step back
  assert.equal(archiveJump(programme, at, at + 10_000), start + 11 * MIN)
  assert.equal(archiveJump(programme, at, at - 10_000), start + 10 * MIN)
  // There is nothing after the last minute
  const last = programme.stop - 50_000
  assert.equal(archiveJump(programme, last, last + 10_000), programme.stop - MIN)
})

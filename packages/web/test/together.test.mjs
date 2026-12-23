// Watching together: the server's clock, where the leader is by now, and what to do about being off
// (core/src/together.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../../core/src/together.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { asTheyCount, comparable, readBeat, sameItem, clockOffset, dueNow, steer, settled, closeEnough, leadAfter, worthAsking, openingTakes, JUMP_SOON } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

test('the quickest answer says what time it is on the server', () => {
  // the server is 5000 ms ahead; one answer was held up on its way back, one on its way there
  const got = clockOffset([
    { sent: 1000, back: 1090, server: 6010 },
    { sent: 2000, back: 2004, server: 7002 },
    { sent: 3000, back: 3080, server: 8075 },
  ])
  assert.equal(got.offset, 5000)
  assert.equal(got.within, 2)
  assert.equal(clockOffset([]), null)
  // (a clock that was set back in between says nothing)
  assert.equal(clockOffset([{ sent: 10, back: 5, server: 100 }]), null)
})

test('where the leader is by now: on from what it said while it plays, right there when it is paused', () => {
  const film = { playing: true, position: 600, timeshift: false, exact: 600.02, at: 50_000 }
  assert.equal(dueNow(film, 52_500, true), 602.52)
  assert.equal(dueNow(film, 52_500, false), 602.5)
  assert.equal(dueNow({ ...film, playing: false }, 52_500, true), 600.02)
  // a channel counts in wall-clock ms, and has the stream's own clock beside it
  const channel = { playing: true, position: 1_700_000_000_000, timeshift: true, exact: 81234.5, at: 50_000 }
  assert.equal(dueNow(channel, 51_000, false), 1_700_000_001)
  assert.equal(dueNow(channel, 51_000, true), 81235.5)
})

test('a judgement takes a run of measurements, and goes by the middle of them', () => {
  assert.equal(settled([0.05, 0.06, 0.05]), null)
  // one that sticks out either way changes nothing
  assert.deepEqual(settled([0.05, 0.05, 0.9, 0.05, -0.4, 0.05]), { off: 0.05, wavers: 0 })
  const noisy = settled([0.01, 0.03, -0.01, 0.02, 0, 0.04, -0.03])
  assert.equal(noisy.off, 0.01)
  assert.ok(Math.abs(noisy.wavers - 0.04) < 1e-9)
})

test('far off is jumped; near, the speed is changed once, a little, for as long as it takes; close is left alone', () => {
  assert.deepEqual(steer(2, true, 0), { jump: true })
  assert.deepEqual(steer(-0.5, true, 0), { jump: true })
  // ahead: slower. behind: faster. By little enough that the picture doesn't stutter, and less near the end
  assert.deepEqual(steer(0.3, true, 0), { rate: 0.95, for: 6000 })
  assert.deepEqual(steer(-0.3, true, 0), { rate: 1.05, for: 6000 })
  assert.deepEqual(steer(0.06, true, 0), { rate: 0.98, for: 3000 })
  assert.deepEqual(steer(0.015, true, 0), { rate: 1, for: 0 })
  assert.deepEqual(steer(-0.019, true, 0), { rate: 1, for: 0 })
})

test('a device that others are looking at plays off what another would jump', () => {
  assert.deepEqual(steer(0.6, true, 0, 1), { rate: 0.95, for: 12000 })
  assert.deepEqual(steer(-1.4, true, 0, 1), { jump: true })
  // Just begun, or somebody skipped: a jump for less, and the rest in a third of the time
  assert.deepEqual(steer(0.6, true, 0, JUMP_SOON, true), { jump: true })
  assert.deepEqual(steer(0.2, true, 0, JUMP_SOON, true), { rate: 0.92, for: 2500 })
  assert.deepEqual(steer(-0.01, true, 0, JUMP_SOON, true), { rate: 1, for: 0 })
  // (its jumps keep landing beside: the rest is played off, as fast)
  assert.deepEqual(steer(0.3, true, 0, undefined, true), { rate: 0.92, for: 3750 })
  assert.equal(settled([0.2, 0.2, 0.2, 0.2]), null)
  assert.deepEqual(settled([0.2, 0.2, 0.2, 0.2], 4), { off: 0.2, wavers: 0 })
})

test('where the measuring wavers, less is asked for: it is not chased', () => {
  assert.equal(closeEnough(0), 0.02)
  assert.ok(Math.abs(closeEnough(0.04) - 0.06) < 1e-9)
  assert.equal(closeEnough(5), 0.12)
  // 50 ms off: put right with a steady measure, left alone with one that wavers by as much
  assert.deepEqual(steer(0.05, true, 0.005), { rate: 0.98, for: 2500 })
  assert.deepEqual(steer(0.05, true, 0.05), { rate: 1, for: 0 })
})

test('a jump that comes out late is aimed further the next time', () => {
  // 0.8 s behind after a jump: most of that is added; then 0.16 s behind: a little more
  const once = leadAfter(0, -0.8)
  assert.ok(Math.abs(once - 0.64) < 1e-9)
  assert.ok(Math.abs(leadAfter(once, -0.16) - 0.768) < 1e-9)
  // ahead after it: less, but never back; and what is far beside says nothing about lateness
  assert.equal(leadAfter(0.1, 0.5), 0)
  assert.equal(leadAfter(0.4, -8), 0.4)
  assert.equal(leadAfter(2.9, -3), 3)
})

test('a film being repackaged is asked for again only when that is quicker than waiting or catching up', () => {
  assert.ok(worthAsking(120) && worthAsking(-30))
  assert.ok(!worthAsking(0.5) && !worthAsking(-3))
  // It learns how long that takes: began 2 s behind, the next is asked for from further on, and a little over
  assert.ok(openingTakes(2.5, -2) > 4.5)
  assert.equal(openingTakes(2.5, 1), 1.5)
  assert.equal(openingTakes(2.5, 9), 0)
  assert.equal(openingTakes(2.5, -99), 15)
})

test("a player's own count is only good for jumps", () => {
  assert.deepEqual(steer(4, false, 0), { jump: true })
  assert.deepEqual(steer(1.5, false, 0), { rate: 1, for: 0 })
  assert.deepEqual(steer(-2.9, false, 0.5), { rate: 1, for: 0 })
})

test('a beat is read with care: only what a leader says gets through', () => {
  const item = { kind: 'movie', id: 'm1' }
  assert.deepEqual(
    readBeat({ item, playing: true, position: 12.5, timeshift: false, exact: 12.51, at: 99, extra: 'x' }),
    { item, playing: true, position: 12.5, timeshift: false, exact: 12.51, at: 99 }
  )
  // (a player that can't be steered says so, and that it has only just begun)
  assert.deepEqual(readBeat({ position: 1, at: 5, stiff: true, joining: true, playing: 1 }),
    { playing: false, position: 1, timeshift: false, at: 5, stiff: true, joining: true })
  assert.equal(readBeat({ position: 1, at: 5, loading: true }).loading, true)
  assert.equal(readBeat({ position: 1, at: 5, loading: 'yes' }).loading, undefined)
  // nothing playing is a beat too; an item that is none is left out
  assert.deepEqual(readBeat({ position: 0, at: 5, item: { kind: 'file', id: '/etc/passwd' } }),
    { playing: false, position: 0, timeshift: false, at: 5 })
  for (const bad of [null, 'x', {}, { position: 1 }, { position: -1, at: 5 }, { position: 1, at: 'now' },
    { position: Infinity, at: 5 }]) assert.equal(readBeat(bad), null)
})

test('the same thing to play: the same id, and for the archive the same programme', () => {
  assert.ok(sameItem({ kind: 'live', id: 'c1', group: 'a' }, { kind: 'live', id: 'c1' }))
  assert.ok(!sameItem({ kind: 'live', id: 'c1' }, { kind: 'movie', id: 'c1' }))
  assert.ok(!sameItem({ kind: 'catchup', id: 'c1', start: 1, stop: 2 }, { kind: 'catchup', id: 'c1', start: 5, stop: 9 }))
  assert.ok(!sameItem(undefined, { kind: 'live', id: 'c1' }))
})

test('a recording an iPhone counts in seconds and a desktop in thousandths of one', () => {
  const on = (kind, timeshift) => ({ item: { kind, id: 'x' }, timeshift })
  // Where they are can be compared; the file's own clock and the seconds from its beginning can't
  assert.deepEqual(comparable(on('recording', true), false), { places: true, clocks: false })
  assert.deepEqual(comparable(on('recording', true), true), { places: true, clocks: true })
  // A channel is the other way round: the clocks are the same, the places are not
  assert.deepEqual(comparable(on('live', true), false), { places: false, clocks: true })
  // A place picked on the bar of one is the same place on the other
  assert.equal(asTheyCount(90, on('recording', true), false), 90_000)
  assert.equal(asTheyCount(90_000, on('recording', false), true), 90)
  assert.equal(asTheyCount(90_000, on('recording', true), true), 90_000)
  assert.equal(asTheyCount(90, on('movie', false), false), 90)
})

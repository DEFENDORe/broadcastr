// A picture that stands still, and what is done about it (src/player/stall.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/stall.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { StallWatch } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))

/**
 * Looks twice a second for `seconds`; the picture stands at `time` unless `play` moves it. Returns what was
 * done and when.
 */
function watch (w, seconds, look, from = 0) {
  const done = []
  for (let now = from; now < from + seconds * 1000; now += 500) {
    const cure = w.look({ now, running: true, more: false, ranges: [], ...look(now) })
    if (cure) done.push([(now - from) / 1000, cure])
  }
  return done
}

test('while it plays, or is paused, nothing is done', () => {
  assert.deepEqual(watch(new StallWatch(), 60, (now) => ({ time: now / 1000, ranges: [[0, 100]] })), [])
  assert.deepEqual(
    watch(new StallWatch(), 60, () => ({ time: 5, running: false, ranges: [[0, 4], [6, 100]], more: true })),
    []
  )
})

test('at the edge of a hole it goes over to the other side, soon', () => {
  const [[when, cure]] = watch(new StallWatch(), 3, () => ({ time: 10, ranges: [[0, 10], [13.2, 20]] }))
  assert.ok(when <= 1.5)
  assert.equal(cure.do, 'jump')
  assert.ok(cure.to > 13.2 && cure.to < 13.4)
})

test('with everything in hand and nothing moving: a nudge, another, then afresh', () => {
  const done = watch(new StallWatch(), 20, () => ({ time: 10, ranges: [[0, 18]] }))
  assert.deepEqual(done.slice(0, 3).map(([, c]) => c.do), ['jump', 'jump', 'restart'])
  assert.ok(done[0][1].to > 10 && done[1][1].to > done[0][1].to)
  assert.ok(done[2][0] < 12)
})

test('a browser that says it is stuck, and has decoded nothing since, is nudged sooner than one that may be busy', () => {
  const busy = watch(new StallWatch(), 6, () => ({ time: 10, ranges: [[0, 25]] }))
  const dead = watch(new StallWatch(), 6, () => ({ time: 10, ranges: [[0, 25]], dead: true }))
  assert.equal(dead[0][1].do, 'jump')
  assert.ok(dead[0][0] >= 1 && dead[0][0] < 2, `stuck: after ${dead[0][0]} s`)
  assert.ok(busy[0][0] >= 2.5, `busy: after ${busy[0][0]} s`)
  // (with nothing in hand it has every reason to wait, whatever it has decoded)
  assert.deepEqual(watch(new StallWatch(), 4, () => ({ time: 10, ranges: [[0, 10.02]], dead: true })), [])
})

test('with nothing in hand: wait while the provider is away, start afresh when there is more to be had', () => {
  assert.deepEqual(watch(new StallWatch(), 30, () => ({ time: 10, ranges: [[0, 10.02]] })), [])
  const [[when, cure]] = watch(new StallWatch(), 10, () => ({ time: 10, ranges: [[0, 10.02]], more: true }))
  assert.equal(cure.do, 'restart')
  assert.ok(when > 4 && when < 7)
})

test('each restart goes further, until it has played well for a while', () => {
  const w = new StallWatch()
  const stuck = watch(w, 25, () => ({ time: 10, ranges: [], more: true }))
  assert.deepEqual(stuck.map(([, c]) => c.tries), [1, 2, 3, 4, 5].slice(0, stuck.length))
  assert.ok(stuck.length >= 3 && stuck.length < 6)
  watch(w, 12, (now) => ({ time: now / 1000, ranges: [[0, 99]] }), 25_000)
  const [[, again]] = watch(w, 10, () => ({ time: 99, ranges: [], more: true }), 37_000)
  assert.equal(again.tries, 1)
})

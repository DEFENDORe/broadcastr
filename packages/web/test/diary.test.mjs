// How each thing that was played went (src/player/diary.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/diary.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
})
const { Diary } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))
const at = (key, status, more = {}) => ({ key, status, waiting: false, error: null, ...more })

/** Goes through [seconds, what is seen], looking every half second in between, as the player does */
function run (steps) {
  const d = new Diary()
  const told = []
  for (let i = 0; i < steps.length; i++) {
    const until = steps[i + 1]?.[0] ?? steps[i][0]
    for (let t = steps[i][0]; t < until || t === steps[i][0]; t += 0.5) told.push(...d.look(t * 1000, steps[i][1]))
  }
  return told
}

test('a channel: when its picture came, how often it stopped, how long it was watched', () => {
  const told = run([
    [0, at('a', 'loading')], [2, at('a', 'playing')], [62, at('a', 'buffering')], [65, at('a', 'playing')],
    [75, at('a', 'paused')], [175, at('a', 'playing')], [185, at(null, 'idle')],
  ])
  assert.deepEqual(told.map((t) => t.what), ['started', 'ended'])
  assert.equal(told[0].start, 2000)
  const e = told[1]
  assert.equal(e.played, 80_000)
  assert.deepEqual([e.stops, e.stopped, e.longest], [1, 3000, 3000])
})

test('seven channels tried and none came: each is told, and why', () => {
  const told = run([
    [0, at('a', 'loading')], [3, at('a', 'loading', { waiting: true })], [20, at('b', 'loading')],
    [22, at('b', 'error', { error: 'It is gone' })], [30, at(null, 'idle')],
  ])
  assert.deepEqual(told.map((t) => [t.what, t.key]), [['stuck', 'a'], ['ended', 'a'], ['ended', 'b']])
  assert.equal(told[1].start, undefined)
  assert.equal(told[1].full, 17_000)
  assert.equal(told[2].error, 'It is gone')
})

test('the same thing asked for again goes on; after an error it is another play', () => {
  const told = run([
    [0, at('a', 'loading')], [1, at('a', 'playing')], [10, at('a', 'loading')], [14, at('a', 'playing')],
    [20, at('a', 'error', { error: 'x' })], [25, at('a', 'loading')], [27, at('a', 'playing')], [30, at(null, 'idle')],
  ])
  assert.deepEqual(told.map((t) => t.what), ['started', 'ended', 'started', 'ended'])
  assert.equal(told[1].stopped, 4000)
  assert.equal(told[2].start, 2000)
})

test('a locked channel left at the question for the PIN is not one without a picture', () => {
  const told = run([
    [0, at('a', 'loading')], [1, at('a', 'loading', { asks: true })], [61, at('a', 'loading')],
    [63, at('a', 'playing')], [70, at(null, 'idle')],
  ])
  assert.deepEqual(told.map((t) => t.what), ['started', 'ended'])
  assert.ok(told[0].start <= 3500, `${told[0].start} ms without the minute it was asked for`)
})

// "Even volume": how much the sound is turned up or down (src/player/loudness.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/loudness.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { Leveller, loudnessOf } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
const STEP = 0.17
const fresh = () => new Leveller({ target: -20, boost: 10, cut: 14 })
/** Plays `seconds` at one loudness; what it does with it at the end */
const play = (l, db, seconds) => {
  let g = 0
  for (let t = 0; t < seconds; t += STEP) g = l.step(db, STEP)
  return g
}
const near = (a, b, by = 1) => assert.ok(Math.abs(a - b) <= by, `${a} is not about ${b}`)

test('a quiet channel comes up and a loud one goes down, to the same level', () => {
  near(play(fresh(), -28, 5), 8)
  near(play(fresh(), -10, 5), -10)
})

test('an advert that is suddenly louder is put right within seconds; what is quiet after it, a moment later', () => {
  const l = fresh()
  play(l, -26, 20)
  assert.ok(play(l, -12, 3) < -6)
  assert.ok(play(l, -26, 1) < -3, 'a pause is not followed')
  assert.ok(play(l, -26, 4) > 0, 'but the programme is back soon')
  near(play(l, -26, 30), 6)
})

test('speech with pauses in it stays steady', () => {
  const l = fresh()
  play(l, -24, 20)
  let least = 99, most = -99
  for (let i = 0; i < 20; i++) {
    for (const [db, s] of [[-24, 2.5], [-48, 0.8]]) {
      const g = play(l, db, s)
      least = Math.min(least, g)
      most = Math.max(most, g)
    }
  }
  assert.ok(most - least < 2.5, `${least} to ${most}`)
})

test('silence is left alone', () => {
  const l = fresh()
  const before = play(l, -24, 20)
  assert.equal(play(l, -80, 30), before)
  assert.equal(play(fresh(), -90, 5), 0)
})

test('never more than the most', () => {
  assert.equal(play(fresh(), -50, 60), 10)
  assert.equal(play(fresh(), -1, 60), -14)
})

test('another channel is sized up quickly', () => {
  const l = fresh()
  play(l, -10, 30)
  l.fresh()
  near(play(l, -28, 2), 8)
})

test('loudness of samples', () => {
  near(loudnessOf(new Float32Array(1000).fill(0.1)), -20, 0.01)
  assert.ok(loudnessOf(new Float32Array(1000)) < -100)
})

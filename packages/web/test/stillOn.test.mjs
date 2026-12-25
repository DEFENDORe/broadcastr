// A game that runs over its programme in the guide still belongs to its channel (src/sports/stillOn.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/sports/stillOn.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { stillOn, RUNS_OVER } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

const MIN = 60_000
const now = 1_700_000_000_000
const game = { start: now - 190 * MIN, stop: now - 10 * MIN }
const news = { start: now - 10 * MIN, stop: now + 20 * MIN }
const list = [{ start: now - 250 * MIN, stop: now - 190 * MIN }, game, news]
const gameOf = (start) => (start === game.start ? 'g1' : undefined)

test('overtime: the next programme has begun, and it is still the game', () => {
  assert.equal(stillOn(list, now, gameOf, () => true), 'g1')
})

test('the game is over: the next programme is what it says', () => {
  assert.equal(stillOn(list, now, gameOf, () => false), undefined)
})

test('a game that has not begun yet is not on', () => {
  const later = [...list, { start: now + 20 * MIN, stop: now + 200 * MIN }]
  const of = (start) => (start === now + 20 * MIN ? 'g2' : undefined)
  assert.equal(stillOn(later, now, of, () => true), undefined)
})

test('nothing from long ago, and nothing without a guide', () => {
  const old = [{ start: now - RUNS_OVER - 200 * MIN, stop: now - RUNS_OVER - MIN }, news]
  assert.equal(stillOn(old, now, () => 'g1', (g) => g === 'g1'), 'g1') // (the news itself, were it one)
  assert.equal(stillOn(old, now, (s) => (s === old[0].start ? 'g1' : undefined), () => true), undefined)
  assert.equal(stillOn(undefined, now, gameOf, () => true), undefined)
})

test('the latest of two games in a row that are both called live', () => {
  const two = [game, news]
  assert.equal(stillOn(two, now, (s) => (s === game.start ? 'g1' : 'g2'), () => true), 'g2')
})

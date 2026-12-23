// Hiding the scores of one day, or of every day (src/sports/spoilers.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/sports/spoilers.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { dayOf, hide, hidingOf, isHidden, statusOf } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)
const at = (day, hour) => new Date(2026, 11, day, hour).getTime()
const game = (day, hour, state = 'post') => ({ start: at(day, hour), state, detail: 'Final/OT' })
const nothing = { spoilerFree: false, spoilerDays: [] }

test('only today’s scores: hidden today and still tomorrow, while the new day shows its own', () => {
  const now = at(18, 20)
  const s = hide(nothing, 'day', [dayOf(now)], now)
  assert.deepEqual(s, { spoilerFree: false, spoilerDays: ['2026-12-18'] })
  assert.deepEqual([game(17, 19), game(18, 13), game(19, 19)].map((g) => isHidden(g, s, now)), [false, true, false])
  const tomorrow = at(19, 9)
  assert.deepEqual([game(18, 13), game(19, 8)].map((g) => isHidden(g, s, tomorrow)), [true, false])
  assert.equal(hidingOf(s, '2026-12-18'), 'day')
  assert.equal(hidingOf(s, '2026-12-19'), 'none')
})

test('a game that goes on past midnight is today’s as well', () => {
  const now = at(19, 0) + 30 * 60_000
  const s = hide(nothing, 'day', [dayOf(now)], now)
  assert.equal(isHidden(game(18, 22, 'in'), s, now), true)
  assert.equal(isHidden(game(18, 22), s, now), false)
})

test('a second day, showing one again, everything, and days long gone', () => {
  const now = at(19, 12)
  const both = hide({ spoilerFree: false, spoilerDays: ['2026-12-10', '2026-12-18'] }, 'day', ['2026-12-19'], now)
  assert.deepEqual(both.spoilerDays, ['2026-12-18', '2026-12-19'])
  assert.deepEqual(hide(both, 'none', ['2026-12-18'], now), { spoilerFree: false, spoilerDays: ['2026-12-19'] })
  const all = hide(both, 'all', ['2026-12-19'], now)
  assert.equal(hidingOf(all, '2026-12-19'), 'all')
  assert.ok(isHidden(game(1, 12), all, now))
  // A day hidden before that is hidden still
  assert.deepEqual(hide(all, 'none', ['2026-12-19'], now), { spoilerFree: false, spoilerDays: ['2026-12-18'] })
})

test('hidden, how a game ended doesn’t say it went to overtime', () => {
  const shown = (detail, state = 'post') => [false, true].map((hidden) => statusOf({ detail, state }, hidden))
  assert.deepEqual(shown('Final/OT'), ['Final/OT', 'Final'])
  assert.deepEqual(shown('FT-Pens'), ['FT-Pens', 'Final'])
  assert.deepEqual(shown('Postponed'), ['Postponed', 'Postponed'])
  assert.deepEqual(shown('3:12 - 3rd', 'in'), ['3:12 - 3rd', 'In progress'])
})

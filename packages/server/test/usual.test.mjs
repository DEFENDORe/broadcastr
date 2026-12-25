// The channels somebody usually has on at about this time (core/src/lib/usual.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-usual-')), 'usual.mjs')
buildSync({
  entryPoints: [join(root, 'packages/core/src/lib/usual.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { usualAt } = await import(pathToFileURL(out).href)

const HOUR = 3600
// (a Saturday, eight in the evening, by this computer's clock)
const now = new Date(2026, 11, 26, 20, 0).getTime()
const at = (daysAgo, hour, minute = 0) => new Date(2026, 11, 26 - daysAgo, hour, minute).getTime()

test('what is on at about this time, the most watched first', () => {
  const plays = [
    { id: 'news', started: at(1, 19, 30), seconds: HOUR },
    { id: 'news', started: at(2, 20, 10), seconds: HOUR },
    { id: 'sport', started: at(3, 20, 0), seconds: 0.5 * HOUR },
    { id: 'breakfast', started: at(1, 7, 0), seconds: 3 * HOUR },
  ]
  assert.deepEqual(usualAt(plays, now), ['news', 'sport'])
})

test('the same day of the week counts for more', () => {
  const plays = [
    { id: 'weekday', started: at(1, 20, 0), seconds: 1.5 * HOUR },
    { id: 'saturday', started: at(7, 20, 0), seconds: HOUR },
  ]
  assert.deepEqual(usualAt(plays, now), ['saturday', 'weekday'])
})

test('a few minutes once is no habit, and a long sitting counts for the hours it went on through', () => {
  assert.deepEqual(usualAt([{ id: 'passed', started: at(1, 20, 0), seconds: 300 }], now), [])
  assert.deepEqual(usualAt([{ id: 'film', started: at(1, 17, 0), seconds: 4 * HOUR }], now), ['film'])
})

test('round midnight is near, both ways', () => {
  const late = new Date(2026, 11, 26, 23, 45).getTime()
  assert.deepEqual(usualAt([{ id: 'night', started: at(2, 0, 30), seconds: HOUR }], late), ['night'])
})

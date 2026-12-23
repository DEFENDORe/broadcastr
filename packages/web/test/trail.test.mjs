// The channel before this one, and the one a number stands for (src/player/trail.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/trail.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { Trail, byNumber } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

const ch = (id, num, variants) => ({ id, num, name: id, variants })
const at = (channel) => ({ channel, lineup: [channel] })
const [a, b, c] = [ch('a', 1), ch('b', 2), ch('c', 3)]

test('the last channel is the one watched before, not one passed on the way', () => {
  const t = new Trail()
  t.moved(at(a), 0)
  assert.equal(t.last, null, 'nothing before the first one')
  t.moved(at(b), 60_000)
  assert.equal(t.last.channel.id, 'a')
  t.moved(at(c), 62_000)
  assert.equal(t.last.channel.id, 'a', 'two seconds on b was passing by')
  assert.deepEqual(t.last.lineup, [a], 'with the list up and down went through')
})

test('going back and forth swaps the two, however short the visit', () => {
  const t = new Trail()
  t.moved(at(a), 0)
  t.moved(at(b), 60_000)
  t.moved(at(a), 61_000)
  assert.equal(t.last.channel.id, 'b')
  t.moved(at(b), 62_000)
  assert.equal(t.last.channel.id, 'a')
})

test('another version of a channel is the same channel; a film in between is no channel', () => {
  const hd = ch('hd', 7, [ch('hd', 7), ch('sd', 8)])
  const t = new Trail()
  t.moved(at(a), 0)
  t.moved(at(hd), 60_000)
  t.moved(at(ch('sd', 8)), 120_000)
  assert.equal(t.last.channel.id, 'a')
  t.moved(null, 180_000)
  assert.equal(t.last.channel.id, 'sd')
  t.moved(at(c), 240_000)
  assert.equal(t.last.channel.id, 'sd', 'still the last channel after a film')
})

test('a number is looked for in the list at hand first, then in all channels', () => {
  const other = ch('other', 2)
  const hd = ch('hd', 7, [ch('hd', 7), ch('sd', 8)])
  assert.equal(byNumber(2, [[a, b], [other, c]]).channel.id, 'b')
  assert.equal(byNumber(3, [[a, b], [other, c]]).channel.id, 'c')
  assert.deepEqual(byNumber(3, [[a, b], [other, c]]).lineup, [other, c], 'up and down go on from there')
  assert.equal(byNumber(8, [[a, hd]]).channel.id, 'hd', 'a number of one of its versions')
  assert.equal(byNumber(12, [[a, b]]), undefined)
  assert.equal(byNumber(1, [[]]), undefined)
})

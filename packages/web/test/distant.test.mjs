// The buttons of a phone used as the remote, as the messages a TV's own remote sends (src/input/distant.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/distant.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { distantKey, onDistantKey } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))
let heard = []
onDistantKey((m) => heard.push(m))
const since = () => {
  const was = heard
  heard = []
  return was
}

test('a press is down and up, and Back is a word of its own', () => {
  distantKey('tap', 'up')
  distantKey('tap', 'options')
  distantKey('tap', 'back')
  assert.deepEqual(since(), ['key:up:down', 'key:up:up', 'key:info:down', 'key:info:up', 'back'])
})

test('held for as long as it is said to be', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (let i = 0; i < 5; i++) { distantKey('hold', 'down'); t.mock.timers.tick(600) }
  assert.deepEqual(since(), ['key:down:down'], 'one press, still down')
  distantKey('up', 'down')
  assert.deepEqual(since(), ['key:down:up'])
  t.mock.timers.tick(5000)
  assert.deepEqual(since(), [], 'and that is all')
})

test('a phone that goes quiet has let go', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  distantKey('hold', 'right')
  t.mock.timers.tick(1400)
  assert.deepEqual(since(), ['key:right:down'])
  t.mock.timers.tick(200)
  assert.deepEqual(since(), ['key:right:up'])
})

test('another button lets go of the one before', () => {
  distantKey('hold', 'left')
  distantKey('hold', 'up')
  distantKey('up', 'up')
  distantKey('up', 'up')
  assert.deepEqual(since(), ['key:left:down', 'key:left:up', 'key:up:down', 'key:up:up'])
})

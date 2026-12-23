// The parts of a film that have played here: joined where they touch, asked a little in from their edges.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/seenParts.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { SeenParts } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))

test('what has played is one stretch while it goes on, and another after a skip', () => {
  const seen = new SeenParts()
  for (let at = 0; at < 60; at += 0.5) seen.add(at - 1, at + 20)
  seen.add(599, 640.4)
  assert.deepEqual(seen.all(), [[0, 79], [599, 640]])
  // (joined when what lies between has played too)
  seen.add(70, 600)
  assert.deepEqual(seen.all(), [[0, 640]])
})

test('a place counts as played a little in from the end, where its picture begins', () => {
  const seen = new SeenParts()
  seen.add(10, 40)
  assert.deepEqual([seen.has(9), seen.has(10), seen.has(38), seen.has(39)], [false, true, true, false])
  seen.clear()
  assert.equal(seen.has(20), false)
})

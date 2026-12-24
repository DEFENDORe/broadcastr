// A live channel's captions on the video's clock (src/player/liveCaptions.ts): each screen lasts until the next.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/liveCaptions.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { placeCaptions } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64')
)

test('a screen lasts until the next one, on the clock the picture has', () => {
  const r = placeCaptions([
    { pts: 101_000, text: 'ONE' }, { pts: 103_500, text: 'ONE\nTWO' }, { pts: 106_000, text: '' },
    { pts: 108_000, text: 'LATER' },
  ], 100, null)
  assert.deepEqual(r.add.map((c) => [c.start, c.end, c.text]), [
    [1, 3.5, 'ONE'], [3.5, 6, 'ONE\nTWO'], [8, 20, 'LATER'],
  ])
  assert.equal(r.closeAt, undefined)
  assert.equal(r.open.text, 'LATER', 'the last one is still showing')
})

test('what was showing from before ends with the first of the next answer', () => {
  const open = { start: 8, end: 20, text: 'LATER' }
  const r = placeCaptions([{ pts: 110_000, text: '' }, { pts: 111_000, text: 'NEXT' }], 100, open)
  assert.equal(r.closeAt, 10)
  assert.deepEqual(r.add.map((c) => [c.start, c.text]), [[11, 'NEXT']])
  // Nothing new: it goes on showing
  const same = placeCaptions([], 100, open)
  assert.deepEqual([same.add.length, same.closeAt, same.open], [0, undefined, open])
})

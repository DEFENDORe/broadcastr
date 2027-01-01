// Which devices get simple graphics from the start (src/lib/smallDevice.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/lib/smallDevice.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
})
const { isSmall } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))

test('a browser that says nothing of its memory is an ordinary device', () => {
  assert.equal(isSmall({}), false)
  assert.equal(isSmall({ cores: 4 }), false)
  assert.equal(isSmall({ memory: 8, cores: 8 }), false)
})

test('one gigabyte or two cores is small', () => {
  assert.equal(isSmall({ memory: 1, cores: 8 }), true)
  assert.equal(isSmall({ cores: 2 }), true)
})

test('a TV stick is small though it has four cores and says nothing of its memory', () => {
  assert.equal(isSmall({ cores: 4, androidTv: {} }), true)
  assert.equal(isSmall({ cores: 4, androidTv: { memory: 920 } }), true)
  assert.equal(isSmall({ cores: 4, androidTv: { memory: 1900 } }), true)
})

test('a TV box with plenty of memory keeps everything', () => {
  assert.equal(isSmall({ cores: 8, androidTv: { memory: 2900 } }), false)
  assert.equal(isSmall({ cores: 2, androidTv: { memory: 2900 } }), true)
})

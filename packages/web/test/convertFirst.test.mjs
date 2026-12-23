// Films this device showed no picture of when repackaged (src/player/convertFirst.ts): remembered,
// so they are converted straight away next time.

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const store = new Map()
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/convertFirst.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { convertFirst, rememberConvertFirst } = await import(
  'data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text)
)

test('a film is remembered once, and only that film', () => {
  assert.equal(convertFirst('lib:a:m:1'), false)
  rememberConvertFirst('lib:a:m:1')
  rememberConvertFirst('lib:a:m:1')
  assert.equal(convertFirst('lib:a:m:1'), true)
  assert.equal(convertFirst('lib:a:m:2'), false)
  assert.equal(JSON.parse(store.get('broadcastr.convertFirst2')).length, 1)
})

test('only the newest few hundred are kept', () => {
  for (let i = 0; i < 400; i++) rememberConvertFirst('film' + i)
  assert.equal(convertFirst('film399'), true)
  assert.equal(convertFirst('film0'), false)
  assert.equal(JSON.parse(store.get('broadcastr.convertFirst2')).length, 300)
})

test('what is stored is no list, or the storage refuses: nothing breaks', () => {
  store.set('broadcastr.convertFirst2', '{"not":"a list"}')
  assert.equal(convertFirst('x'), false)
  store.set('broadcastr.convertFirst2', 'not json')
  assert.equal(convertFirst('x'), false)
  const set = localStorage.setItem
  localStorage.setItem = () => { throw new Error('full') }
  assert.doesNotThrow(() => rememberConvertFirst('x'))
  localStorage.setItem = set
})

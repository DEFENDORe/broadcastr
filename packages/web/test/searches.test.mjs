// The searches that are kept: the newest first, each once, and not for ever.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/data/searches.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { withSearch } = await import(
  'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64')
)

test('a search goes in front, once, however it was written', () => {
  assert.deepEqual(withSearch([], 'hockey'), ['hockey'])
  assert.deepEqual(withSearch(['news', 'Hockey'], '  hockey '), ['hockey', 'news'])
  assert.deepEqual(withSearch(['news'], 'late   night  show'), ['late night show', 'news'])
})

test('a letter was no search, and only the last dozen are kept', () => {
  assert.deepEqual(withSearch(['news'], 'h'), ['news'])
  assert.deepEqual(withSearch(['news'], '  '), ['news'])
  const many = Array.from({ length: 12 }, (_, i) => 'search ' + i)
  const next = withSearch(many, 'one more')
  assert.equal(next.length, 12)
  assert.equal(next[0], 'one more')
  assert.ok(!next.includes('search 11'))
})

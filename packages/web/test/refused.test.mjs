// What the player says when a stream can't be had (src/player/refused.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/refused.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { refusedInWords } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)

test('what a provider answered is said in words, and never as a number', () => {
  assert.match(refusedInWords(404, true), /catch-up doesn't have this programme/)
  assert.match(refusedInWords(404, false), /doesn't have this channel/)
  for (const busy of [409, 429, 458, 509]) assert.match(refusedInWords(busy, true), /streams .* are in use/)
  assert.match(refusedInWords(403, true), /refused this programme/)
  assert.match(refusedInWords(502, false), /has a problem/)
  assert.match(refusedInWords(undefined, true), /connection was lost/)
  for (const status of [undefined, 400, 401, 403, 404, 406, 409, 410, 429, 458, 500, 503, 509]) {
    for (const archive of [true, false]) assert.doesNotMatch(refusedInWords(status, archive), /\d|undefined/)
  }
})

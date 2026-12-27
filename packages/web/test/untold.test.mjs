// Which failures nobody took up are said on the screen (src/app/untold.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/app/untold.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { untold } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
const refused = (status, words = 'Only an admin can do that.') => Object.assign(new Error(words), { status })

test('what the server refused after a press is said, once', () => {
  assert.equal(untold({ reason: refused(403), since: 300 }), 'Only an admin can do that.')
  assert.equal(untold({ reason: refused(500, 'The disk is full.'), since: 4000 }), 'The disk is full.')
  assert.equal(untold({ reason: refused(403), since: 300, shown: 'Only an admin can do that.' }), undefined)
  assert.equal(untold({ reason: refused(403), since: 300, shown: 'Saved.' }), 'Only an admin can do that.')
})

test('what the page asked by itself, and what is said elsewhere, stays quiet', () => {
  assert.equal(untold({ reason: refused(500), since: 60_000 }), undefined)
  assert.equal(untold({ reason: refused(500), since: Infinity }), undefined)
  assert.equal(untold({ reason: refused(401), since: 300 }), undefined)
  assert.equal(untold({ reason: refused(0), since: 300 }), undefined)
})

test('a fault of the page itself is for the log, not for people', () => {
  assert.equal(untold({ reason: new TypeError('x is undefined'), since: 300 }), undefined)
  assert.equal(untold({ reason: 'text', since: 300 }), undefined)
  assert.equal(untold({ reason: undefined, since: 300 }), undefined)
})

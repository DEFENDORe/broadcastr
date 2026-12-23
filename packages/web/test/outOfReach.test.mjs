// Which providers have no stream left for this device (src/data/outOfReach.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/data/outOfReach.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { outOfReach } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

const source = (inUse, limit, yours) => ({ id: 's', name: 'S', inUse, limit, yours, full: inUse >= limit })
const archive = (sourceId) => ({ kind: 'catchup', channel: { id: 'c', name: 'C', sourceId } })

test('one stream, and it is ours: every channel can be watched', () => {
  assert.deepEqual(outOfReach([source(1, 1, 1)], null), [])
})

test('one stream, and somebody else has it', () => {
  assert.deepEqual(outOfReach([source(1, 1, 0)], null), ['s'])
  assert.deepEqual(outOfReach([source(2, 2, 1)], null), [], 'of two, ours makes room')
})

test('a programme from the archive is ours too', () => {
  assert.deepEqual(outOfReach([source(1, 1, 0)], archive('s')), [])
  assert.deepEqual(outOfReach([source(1, 1, 0)], archive('another')), ['s'])
})

test('a provider with a stream to spare is never out of reach', () => {
  assert.deepEqual(outOfReach([source(1, 2, 0)], null), [])
})

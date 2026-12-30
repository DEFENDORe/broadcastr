// What an open page does with an answer it has had before (src/lib/alike.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-alike-')), 'x.mjs')
buildSync({
  entryPoints: [join(dirname(fileURLToPath(import.meta.url)), '../src/lib/alike.ts')],
  bundle: true, format: 'esm', outfile: out, logLevel: 'silent',
})
const { alike } = await import(pathToFileURL(out).href)

test('the same episodes again are the same, one more is not', () => {
  const had = [{ id: 'a', episode: 1 }, { id: 'b', episode: 2 }]
  assert.ok(alike(had, structuredClone(had)))
  assert.ok(!alike(had, [...had, { id: 'c', episode: 3 }]))
  assert.ok(!alike(had, [{ id: 'a', episode: 1, title: 'Named' }, had[1]]))
  assert.ok(alike(undefined, undefined))
  assert.ok(!alike(undefined, had[0]))
})

// Unit tests for grouping quality versions of a channel into one row.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(mkdtempSync(join(tmpdir(), 'bcr-variants-')), 'variants.mjs')
buildSync({
  entryPoints: [join(here, '..', '..', 'core', 'src', 'lib', 'variants.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { baseName, mergeVariants } = await import(pathToFileURL(out).href)

test('channel numbers group however they are spaced', () => {
  assert.equal(baseName('CA| TSN 1 HD'), baseName('CA| TSN1 FHD'))
  assert.equal(baseName('CA| TSN2 FHD'), baseName('CA| TSN 2 HD'))
  assert.equal(baseName('CA| TSN-3 SD'), baseName('CA| TSN 3'))
  assert.notEqual(baseName('CA| TSN 1'), baseName('CA| TSN 2'))
  assert.notEqual(baseName('US| ESPN 2'), baseName('US| ESPN 20'))
  assert.equal(baseName('CA| Sportsnet 360 HD'), baseName('CA| SPORTSNET 360'))
})

test('the row offers catch-up if any version has it', () => {
  const ch = (id, name, more) => ({ id, name, sourceId: 's', group: 'News', url: '', ...more })
  const [row] = mergeVariants([
    ch('a', 'News 1 FHD'), ch('b', 'News 1 HD', { archiveDays: 3 }), ch('c', 'News 1 SD', { catchup: { type: 'xc', days: 7 } }),
  ], 'best')
  assert.deepEqual([row.id, row.archiveDays], ['a', 7])
  assert.equal(mergeVariants([ch('a', 'News 1 FHD'), ch('b', 'News 1 HD')], 'best')[0].archiveDays, undefined)
})

test('a version chosen by hand goes first, whatever the settings would pick', () => {
  const ch = (id, name) => ({ id, name, sourceId: 's', group: 'News', url: '' })
  const list = [ch('a', 'News 1 FHD'), ch('b', 'News 1 HD'), ch('c', 'News 1 SD')]
  assert.equal(mergeVariants(list, 'best')[0].id, 'a')
  const [row] = mergeVariants(list, 'best', new Set(['c']))
  assert.deepEqual(row.variants.map((v) => v.id), ['c', 'a', 'b'])
  // (one that isn't among them changes nothing)
  assert.equal(mergeVariants(list, 'best', new Set(['z']))[0].id, 'a')
})

test('channels said to be one are versions of each other, whatever they are called', () => {
  const ch = (id, name) => ({ id, name, sourceId: id === 'c' ? 'other' : 's', group: 'News', url: '' })
  const list = [ch('a', 'News 1 HD'), ch('x', 'Films'), ch('b', 'First News'), ch('c', 'News One FHD')]
  assert.equal(mergeVariants(list, 'best').length, 4, 'by their names they are four')
  const one = new Set(['a', 'b', 'c'])
  const rows = mergeVariants(list, 'best', undefined, (c) => (one.has(c.id) ? 'join' : c.id))
  // One row where the first of them was, the best quality first
  assert.deepEqual(rows.map((c) => c.id), ['c', 'x'])
  assert.deepEqual(rows[0].variants.map((v) => v.id), ['c', 'a', 'b'])
})

test('versions merge into one row', () => {
  const ch = (id, name) => ({ id, name, sourceId: 's', group: 'Sports', url: '' })
  const rows = mergeVariants(
    [ch('a', 'CA| TSN 1 HD'), ch('b', 'CA| TSN1 FHD'), ch('c', 'CA| TSN2 FHD'), ch('d', 'CA| TSN 2 HD')],
    'hd'
  )
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => r.variants?.length), [2, 2])
})

test('a bracket loses its quality words, and not what else it says', () => {
  for (const [a, b] of [
    ['TSN 1', 'TSN 1 (Backup)'], ['RTL', 'RTL (720p)'], ['RTL', 'RTL [FHD 50fps]'], ['CNN', 'CNN (HD Backup Feed)'],
    ['CNN', 'CNN (Backup 2)'], ['CNN', 'CNN (Full HD)'], ['CNN HD', 'CNN (4K)'], ['CNN', 'CNN (Low FPS)'],
    ['CNN', 'CNN {HD+}'], ['FOX (WNYW)', 'FOX (WNYW HD)'], ['FOX (WNYW FHD)', 'FOX  [WNYW HD]'], ['TNT (East)', 'TNT (East) HD'],
  ]) assert.equal(baseName(a), baseName(b), `${a} = ${b}`)
  for (const [a, b] of [
    ['FOX (WNYW HD)', 'FOX (KTTV HD)'], ['TNT (East HD)', 'TNT (West HD)'], ['FOX (WNYW HD)', 'FOX HD'], ['CNN (US)', 'CNN (UK)'],
  ]) assert.notEqual(baseName(a), baseName(b), `${a} ≠ ${b}`)
})

// Which copies are one title: those with one name, those TMDB matched to one film, and never one that somebody
// matched by itself, which goes by its match alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-copies-')), 'copies.mjs')
buildSync({
  entryPoints: [join(root, 'packages/core/src/lib/vodVersions.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { displayTitle, mergeVod } = await import(pathToFileURL(out).href)

const copy = (id, name, sourceId = 'lib:1') => ({ id, name, sourceId, group: 'Films' })
/** Each title as the ids of its copies */
const titles = (list) => list.map((t) => (t.versions ?? [t]).map((v) => v.id).sort().join('+'))
const merged = (list, tmdb = {}, alone = []) =>
  titles(mergeVod(list, 'best', (x) => tmdb[x.id], (x) => alone.includes(x.id)))

const LIST = [copy('a', 'Alien (1979)'), copy('b', 'Alien (1979) 4K'), copy('p', 'EN - Aliens (1986)', 'provider')]

test('copies with one name are one title, and so are those TMDB matched to one film', () => {
  assert.deepEqual(merged(LIST), ['a+b', 'p'])
  assert.deepEqual(merged(LIST, { a: 1, p: 1 }), ['a+b+p'])
  // (another match by itself parts nothing: nobody said they are two films, and their names agree)
  assert.deepEqual(merged(LIST, { a: 1, b: 2 }), ['a+b', 'p'])
})

test('one matched by itself goes by its match, not by its name', () => {
  // …to the film another copy is: it is listed with that one, and no longer with those of its name
  assert.deepEqual(merged(LIST, { b: 2, p: 2 }, ['b']), ['a', 'b+p'])
  // (whichever of them the list has first)
  assert.deepEqual(merged([LIST[2], LIST[1], LIST[0]], { b: 2, p: 2 }, ['b']), ['b+p', 'a'])
  // …to a film nothing else is, or to none at all: a title of its own
  assert.deepEqual(merged(LIST, { a: 1, b: 2 }, ['b']), ['a', 'b', 'p'])
  assert.deepEqual(merged(LIST, { a: 1 }, ['b']), ['a', 'b', 'p'])
})

test('given the same match as the others, it is one title with them again', () => {
  assert.deepEqual(merged(LIST, { a: 1, b: 1 }, ['b']), ['a+b', 'p'])
  assert.deepEqual(merged(LIST, { a: 1, b: 1 }, ['a', 'b']), ['a+b', 'p'])
  // Two of one name, each by itself and neither matched: two titles
  assert.deepEqual(merged(LIST, {}, ['a', 'b']), ['a', 'b', 'p'])
})

test('a year in a title is part of it, and copies with and without the one it was made in are one', () => {
  const list = [
    copy('a', 'Blade Runner 2049 (2017)'), copy('b', 'EN - Blade Runner 2049'), copy('c', 'Blade Runner 2049 (2017) 4K'),
    copy('d', 'Blade Runner (1982)'), copy('e', 'Dune 2021'), copy('f', 'Dune (2021) FHD'),
  ]
  assert.deepEqual(merged(list), ['a+b+c', 'd', 'e+f'])
  assert.equal(displayTitle('EN - Blade Runner 2049'), 'Blade Runner 2049')
  assert.equal(displayTitle('Dune 2021 4K'), 'Dune (2021)')
})

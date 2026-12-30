// The better names of a search, given to results that keep their places (src/data/searchInPlace.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-inplace-')), 'x.mjs')
buildSync({
  entryPoints: [join(dirname(fileURLToPath(import.meta.url)), '../src/data/searchInPlace.ts')],
  bundle: true, format: 'esm', outfile: out, logLevel: 'silent',
})
const { inPlace, refreshed } = await import(pathToFileURL(out).href)

test('names and posters change, places and cards do not', () => {
  const was = { channels: [], series: [], movies: [{ id: 'b', name: 'B 4K' }, { id: 'a', name: 'A' }, { id: 'c', name: 'C' }] }
  const better = { channels: [], series: [], movies: [
    { id: 'a', name: 'A', title: 'Proper', year: '2001', poster: 'p', versions: [{ id: 'a' }, { id: 'b' }] },
    { id: 'c', name: 'C' },
  ] }
  const now = inPlace(was, better)
  assert.deepEqual(now.movies.map((m) => [m.id, m.title, m.poster]), [['b', 'Proper', 'p'], ['a', 'Proper', 'p'], ['c', undefined, undefined]])
  assert.equal(now.movies[0].name, 'B 4K')
})

test('looked at while the lists change: what was there stays put, new ones come behind it, gone ones go', () => {
  const was = { channels: [{ id: 'tv' }], series: [], movies: [{ id: 'b', name: 'B' }, { id: 'gone' }, { id: 'a', name: 'A' }, { id: 'a4k' }] }
  const now = {
    channels: [{ id: 'new' }, { id: 'tv' }], series: [{ id: 's' }],
    movies: [{ id: 'n' }, { id: 'a', name: 'A', title: 'Proper', versions: [{ id: 'a' }, { id: 'a4k' }] }, { id: 'b', name: 'B' }],
  }
  const res = refreshed(was, now)
  assert.deepEqual(res.movies.map((m) => m.id), ['b', 'a', 'n'], 'two copies that became one card are one')
  assert.equal(res.movies[1].title, 'Proper')
  assert.deepEqual(res.channels.map((c) => c.id), ['tv', 'new'])
  assert.deepEqual(res.series.map((c) => c.id), ['s'])
})

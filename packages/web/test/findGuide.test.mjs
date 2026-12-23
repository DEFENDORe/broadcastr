// Searching for a guide channel by name and by what is on (src/views/programme/findGuide.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/views/programme/findGuide.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { searchable, findGuides } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)
const channel = (id, name) => ({ key: `src-movie|${id}`, name, source: 'Guide' })
const entries = searchable(
  [
    channel('old.us', 'Old Movies'), channel('one.us', 'Movie One'), channel('movie.us', 'Movie'),
    channel('quiz.us', 'Quiz Time'), channel('food.us', 'Food'), channel('empty.us', 'Empty'),
  ],
  {
    'src-movie|quiz.us': 'Movie Night',
    'src-movie|food.us': 'A Great Movie · Amélie’s Table',
    'src-movie|one.us': 'News at Ten',
  }
)
const find = (q, limit) => findGuides(entries, q, limit).map((g) => g.name)

test('what a channel is called comes first, then what it is showing', () => {
  assert.deepEqual(find('movie'), ['Movie', 'Movie One', 'Old Movies', 'Quiz Time', 'Food'])
  assert.deepEqual(find('movie', 2), ['Movie', 'Movie One'])
})

test('every word has to be there, in the name or in what is on', () => {
  assert.deepEqual(find('news ten'), ['Movie One'])
  assert.deepEqual(find('one news'), ['Movie One'])
  assert.deepEqual(find('news food'), [])
})

test('accents, capitals and apostrophes don’t count; the episode does', () => {
  assert.deepEqual(find("AMELIE'S"), ['Food'])
  assert.deepEqual(find('amelies table'), ['Food'])
})

test('the id counts, the name of the guide it is in does not', () => {
  assert.deepEqual(find('food.us'), ['Food'])
  assert.deepEqual(find('src'), [])
})

test('nothing typed is the whole list, also before what is on is known', () => {
  assert.equal(find('').length, 6)
  assert.deepEqual(findGuides(searchable([channel('a', 'One'), channel('b', 'Two')], {}), 'two').map((g) => g.name), [
    'Two',
  ])
})

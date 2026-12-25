// What makes a search forgiving: numbers in digits or words, accents and apostrophes, and typos
// (core/src/lib/searchWords.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-words-')), 'words.mjs')
buildSync({
  entryPoints: [join(root, 'packages/core/src/lib/searchWords.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { fold, hasWords, rank, apart, meant } = await import(pathToFileURL(out).href)

const finds = (title, search) => hasWords(fold(title), fold(search).split(' '))

test('a number is found in digits, in words and in Roman numerals', () => {
  assert.ok(finds("Ocean's Eleven (2001)", 'oceans 11'))
  assert.ok(finds('Oceans 11', 'oceans eleven'))
  assert.ok(finds('Rocky II', 'rocky 2'))
  assert.ok(finds('Rocky 2', 'rocky ii'))
  assert.ok(finds('Rocky II', 'rocky two'))
  assert.ok(finds('US| NEWS ONE HD', 'news 1'))
  assert.ok(finds('Se7en', 'se7en'))
})

test('a digit is a word of its own: not part of a year or of another number', () => {
  assert.ok(!finds('Blade Runner 2049', 'blade runner four'))
  assert.ok(!finds('The Matrix (1999)', 'matrix one'))
  assert.ok(!finds('Hawaii Five-0', 'hawaii 2'), 'the ii in Hawaii is no two')
  assert.ok(finds('Blade Runner 2049', 'runner 20'), 'as typed, a part of a word still finds it')
})

test('accents, apostrophes and punctuation are nothing', () => {
  assert.ok(finds('Amélie', 'amelie'))
  assert.ok(finds("Schindler's List", 'schindlers list'))
  assert.ok(finds('Spider-Man: No Way Home', 'spiderman no way') === false, 'two words are not one')
  assert.ok(finds('Spider-Man: No Way Home', 'spider man no way'))
  assert.ok(finds('Fast & Furious', 'fast and furious'))
  assert.equal(fold('  WALL·E  '), 'wall e')
})

test('the best answer first', () => {
  const words = ['alien']
  const order = ['aliens vs predator', 'alien', 'the alien within', 'salient points']
    .sort((a, b) => rank(a, 'alien', words) - rank(b, 'alien', words))
  assert.deepEqual(order, ['alien', 'aliens vs predator', 'the alien within', 'salient points'])
})

test('how far apart two words are', () => {
  assert.equal(apart('interstellar', 'intersteller', 2), 1)
  assert.equal(apart('teh', 'the', 2), 1, 'two letters swapped are one slip')
  assert.equal(apart('matrix', 'matrxi', 2), 1)
  assert.equal(apart('avatar', 'avengers', 2), 3)
})

test('a word that is in no title is put right by the nearest that is', () => {
  const vocabulary = new Map([['interstellar', 2], ['interstate', 1], ['oceans', 3], ['ocean', 9], ['eleven', 1]])
  const known = (w) => [...vocabulary.keys()].some((v) => v.includes(w))
  assert.deepEqual(meant(['intersteller'], known, vocabulary), ['interstellar'])
  // (of two as near, the one more titles have: and a title with "oceans" has "ocean" in it)
  assert.deepEqual(meant(['oceasn', 'eleven'], known, vocabulary), ['ocean', 'eleven'])
  // (what is the beginning of a word that exists is somebody still typing, and is left alone)
  assert.equal(meant(['inters'], known, vocabulary), undefined)
  assert.equal(meant(['xyzzy'], known, vocabulary), undefined, 'nothing near it')
  assert.equal(meant(['teh'], known, new Map([['the', 50]])), undefined, 'too short to say')
})

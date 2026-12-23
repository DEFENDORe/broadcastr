// Unit tests for which sound track and subtitles a film starts with.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(mkdtempSync(join(tmpdir(), 'bcr-tracks-')), 'tracks.mjs')
buildSync({
  entryPoints: [join(here, '..', '..', 'core', 'src', 'lib', 'tracks.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { langOf, pickAudio, pickSubtitle } = await import(pathToFileURL(out).href)

test('a language is one, however a file spells it', () => {
  assert.deepEqual(['fre', 'fra', 'FR', 'fr-CA'].map(langOf), ['fr', 'fr', 'fr', 'fr'])
  assert.deepEqual([undefined, '', 'und'].map(langOf), ['', '', ''])
  assert.equal(langOf('jpn'), 'jpn', 'one it has no two letters for is still itself')
})

test('the sound starts in the language asked for, or as the file has it', () => {
  const tracks = [{ lang: 'eng' }, { lang: 'fre' }, { lang: 'fre' }, {}]
  assert.equal(pickAudio(tracks, ''), 0)
  assert.equal(pickAudio(tracks, 'fr'), 1, 'the first of them')
  assert.equal(pickAudio(tracks, 'de'), 0, 'the file has no German')
  assert.equal(pickAudio([], 'fr'), 0)
})

test('subtitles: never, always, or when the sound is in another language', () => {
  const subs = [{ lang: 'fre' }, { lang: 'eng', forced: true }, { lang: 'eng' }]
  const wish = (subtitles, subLang = 'en') => ({ audioLang: '', subtitles, subLang })
  assert.equal(pickSubtitle(subs, 'fre', wish('off')), -1)
  assert.equal(pickSubtitle(subs, 'eng', wish('on')), 2, 'the whole of them, not the forced lines')
  assert.equal(pickSubtitle(subs, 'eng', wish('on', 'de')), -1, 'none in that language: none, not another')
  // The sound is in another language: all of it is read. In one's own, only what is said in another.
  assert.equal(pickSubtitle(subs, 'fre', wish('foreign')), 2)
  assert.equal(pickSubtitle(subs, 'eng', wish('foreign')), 1)
  assert.equal(pickSubtitle(subs, undefined, wish('foreign')), 1, 'a sound that doesn\'t say is taken for one\'s own')
  assert.equal(pickSubtitle([{ lang: 'fre' }], 'eng', wish('foreign')), -1)
})

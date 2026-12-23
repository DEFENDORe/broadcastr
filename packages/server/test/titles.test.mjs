// What a provider calls a title, and what is shown and looked up of that: its tags are no part of the name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-titles-')), 'titles.mjs')
buildSync({
  entryPoints: [join(root, 'packages/core/src/lib/tmdb.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { cleanTitle } = await import(pathToFileURL(out).href)

test('a tag before a title is no part of it: a language, a quality, or two with a slash between', () => {
  const titles = (names) => names.map((n) => { const { title, year } = cleanTitle(n); return `${title}|${year ?? ''}` })
  assert.deepEqual(
    titles(['EN - The Long Road (2024)', 'SD/CAM - The Long Road (2024)', 'SC-4K - The Long Road (2024) (MULTI SUB)']),
    ['The Long Road|2024', 'The Long Road|2024', 'The Long Road|2024']
  )
  // (a word of the title itself stays, also when it is short and in capitals)
  assert.equal(titles(['FROM (2022)'])[0], 'FROM|2022')
  assert.equal(titles(['UP - The Making Of (2009)'])[0].endsWith('|2009'), true)
})

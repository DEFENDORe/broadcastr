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
  stdin: {
    contents: `export { cleanTitle, titleQueries } from './tmdb'
      export { displayTitle, langOf, versionLabel, vodKey } from './vodVersions'
      export { keepTitle } from './contentFilter'`,
    resolveDir: join(root, 'packages/core/src/lib'),
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { cleanTitle, displayTitle, keepTitle, langOf, titleQueries, versionLabel, vodKey } =
  await import(pathToFileURL(out).href)

const titles = (names) => names.map((n) => { const { title, year } = cleanTitle(n); return `${title}|${year ?? ''}` })

test('a tag before a title is no part of it: a language, a quality, or two with a slash between', () => {
  assert.deepEqual(
    titles(['EN - The Long Road (2024)', 'SD/CAM - The Long Road (2024)', 'SC-4K - The Long Road (2024) (MULTI SUB)']),
    ['The Long Road|2024', 'The Long Road|2024', 'The Long Road|2024']
  )
  // (a word of the title itself stays, also when it is short and in capitals)
  assert.equal(titles(['FROM (2022)'])[0], 'FROM|2022')
  assert.equal(titles(['UP - The Making Of (2009)'])[0].endsWith('|2009'), true)
})

test('tags people have go, however they are set apart', () => {
  for (const tag of [
    'EN - ', 'ISR - ', 'SC-4K - ', '|EN| ', 'NF - ', 'DE: ', 'FR - ', 'DE - ', 'IT - ', 'ES - ', 'PT/BR - ', 'EXYU - ',
    'EX-YU - ', 'LAT - ', 'AR-SUB - ', 'EN-TOP - ', '4K - ', '4K-EN - ', 'UHD: ', 'AMZ - ', 'D+ - ', 'HBO - ',
    'Netflix - ', 'APPLE TV+ - ', '|FR| 4K - ', '[EN] ', '(US) ', '[4K] ', 'EN| ', 'EN | ', 'EN: ', 'DE:', 'en - ',
    'VOSTFR - ', 'MULTI - ', 'POL - ', 'SWE – ', '|NL| - ', 'QFR - ', '3D - ',
  ]) {
    const name = `${tag}The Long Road (2024)`
    assert.equal(displayTitle(name), 'The Long Road (2024)', name)
    assert.deepEqual(titles([name]), ['The Long Road|2024'], name)
    assert.deepEqual(vodKey(name), vodKey('The Long Road (2024)'), name)
  }
})

test('titles that begin like a tag stay whole', () => {
  for (const name of [
    'NCIS - Los Angeles', 'NCIS: Los Angeles', 'CSI - Miami', 'CSI: Miami', 'FBI - Most Wanted', 'FBI: International',
    'AVP - Alien vs. Predator', 'JFK - Revisited', 'UFO - Target Earth', 'SAS - Rogue Heroes', 'SAS: Rogue Heroes',
    'WWE - Raw', 'IT - Welcome to Derry', 'IT: Welcome to Derry', 'It: Chapter Two', 'IT - Chapter Two', 'Hi-De-Hi!',
    'De-Lovely', 'PT-109', 'PT-109 - The Boat', 'Multi-Facial', 'Es-cape', 'Ca-Bau', 'US', 'Us', 'Max', 'Hi - Lo',
    'X-Men', 'X-Men: Apocalypse', 'Spider-Man - Homecoming', 'SWAT - Under Siege', 'ET - The Extra-Terrestrial',
    'AI - Artificial Intelligence', 'MI-5', 'TRON: Legacy', 'DC - Titans', 'Re:Zero', 'M', '9', 'ER', 'Cam', 'Ma',
    'LOL - Laugh Out Loud', 'WALL-E', 'Se7en', 'xXx - Return of Xander Cage', 'NO: A Film', '[REC]',
  ]) {
    assert.equal(displayTitle(`${name} (2007)`), `${name} (2007)`, name)
    assert.equal(cleanTitle(`${name} (2007)`).title, name.replace(/[.]+/g, ' ').replace(/\s+/g, ' '), name)
    // …with a tag in front as well
    assert.equal(displayTitle(`EN - ${name} (2007)`), `${name} (2007)`, name)
  }
  assert.deepEqual(titles(['[REC] (2007)', '[REC] 2 (2009)', '[REC] 3 Genesis (2012) [1080p]']),
    ['[REC]|2007', '[REC] 2|2009', '[REC] 3 Genesis|2012'])
  assert.notDeepEqual(vodKey('NCIS - Los Angeles'), vodKey('Los Angeles'))
  assert.notDeepEqual(vodKey('[REC] 2 (2009)'), vodKey('2 (2009)'))
})

test('the tag still says which copy it is, and in which language', () => {
  assert.deepEqual(['EN - A', '|FR| A', 'DE: A', 'NF - A', 'NCIS - A', 'De-Lovely'].map(langOf),
    ['en', 'fr', 'de', undefined, undefined, undefined])
  assert.equal(versionLabel({ id: 'a', sourceId: 's', group: 'G', name: 'EN - Alien 4K' }), 'EN · 4K')
  assert.equal(versionLabel({ id: 'a', sourceId: 's', group: 'G', name: 'NCIS - Hawaii' }), 'G')
})

test('a title of one letter is looked up by it, and no other is cut down to one', () => {
  for (const t of ['9', 'X', 'M']) assert.deepEqual(titleQueries(`${t} (2009)`), { queries: [t], year: '2009' })
  assert.deepEqual(titleQueries('X: The Film').queries, ['X: The Film'])
})

test('a title is dropped for its language only when that is a tag: IT and NO are words too', () => {
  const p = {
    enabled: true, langs: ['en'], regions: [], unlabeled: true, adult: false, includeWords: [], excludeWords: [], overrides: {},
  }
  for (const name of ['IT: Chapter Two', 'IT - Welcome to Derry', 'NO: A Film', 'EN - Heat', 'NCIS - LA']) {
    assert.equal(keepTitle(name, p), true, name)
  }
  for (const name of ['IT - La vita è bella', '|IT| Il padrino', 'IT | Il padrino', 'NO - Kon-Tiki', 'DE: Das Boot']) {
    assert.equal(keepTitle(name, p), false, name)
  }
})

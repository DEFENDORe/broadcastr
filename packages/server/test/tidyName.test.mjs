// A channel's name without its provider's tag (core/src/lib/tidyName.ts): what goes, and what is left alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-tidy-')), 'tidy.mjs')
buildSync({
  entryPoints: [join(root, 'packages/core/src/lib/tidyName.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { tidyName, tagOf } = await import(pathToFileURL(out).href)

test('the ways providers tag a channel', () => {
  const cases = [
    ['US| NEWS ONE HD', 'NEWS ONE HD'],
    ['CA|TSN 1', 'TSN 1'],
    ['|US| ESPN 2 ᴴᴰ', 'ESPN 2 ᴴᴰ'],
    ['EN| Discovery', 'Discovery'],
    ['PRIME| AMC+ ᴿᴬᵂ', 'AMC+ ᴿᴬᵂ'],
    ['NHL TEAM| BOSTON BRUINS', 'BOSTON BRUINS'],
    ['AHL-TEAM| PROVIDENCE', 'PROVIDENCE'],
    ['US| PRIME| AMC+', 'AMC+'],
    ['UK: Sky News', 'Sky News'],
    ['US - CNN', 'CNN'],
    ['DE | Das Erste HD', 'Das Erste HD'],
    ['FR • TF1', 'TF1'],
    ['[US] CNN', 'CNN'],
    ['(CA) CBC Toronto', 'CBC Toronto'],
    ['[UK] - BBC One', 'BBC One'],
    ['usa: Fox', 'Fox'],
    ['24/7 ALL RISE', 'ALL RISE'],
    ['24/7| Drama VIP', 'Drama VIP'],
    ['24-7 - Comedy', 'Comedy'],
    ['US| 24/7 FRIENDS', 'FRIENDS'],
    ['24/7 S  W  A  T', 'S  W  A  T'],
  ]
  for (const [name, tidy] of cases) assert.equal(tidyName(name), tidy, name)
})

test('what is no tag stays', () => {
  const same = [
    'NEWS ONE HD',
    'CNN',
    // (a game's state, and what is on, written with bars)
    'ENDED | SOUTH AFRICA U17 VS. BOTSWANA U17 | Sun 06 Dec 02:00 EST (US)',
    'NHL | 01 -',
    'NEXT | BKN - NETS VS DAL - MAVERICKS | Wed 16 Dec 18:30 EST (US)',
    'CA (SN+ 001) | Sportsnet Central: Dec. 22 (2026-12-23 05:00:00)',
    '(FLSP 001) | FloLive: India vs South Africa (2026-12-12 03:00:00)',
    // (letters that are no place)
    'ABC: World News',
    'TNT - Sports',
    'HBO | 2',
    '(NEW) Channel',
    // (the quality is part of the name)
    '4K| SPORTS 1',
    'UHD| Nature',
    // (nothing of a name would be left)
    'US| 1',
    'US|',
    'CA| +',
    '24/7',
    '24/7 1',
    '247 Sports',
    ':Disney+ USA  170',
    'Serie A: Bologna vs Palermo @ Dec 15 2:50 PM :Paramount+  03',
  ]
  for (const name of same) assert.equal(tidyName(name), name, name)
})

test('the tag itself, for what is listed under it', () => {
  assert.deepEqual(tagOf('US| NEWS'), { tag: 'US', rest: 'NEWS' })
  assert.deepEqual(tagOf('|EN| ACTION'), { tag: 'EN', rest: 'ACTION' })
  assert.deepEqual(tagOf('[uk] - Sports'), { tag: 'UK', rest: 'Sports' })
  assert.deepEqual(tagOf('NHL TEAM| EAST'), { tag: 'NHL TEAM', rest: 'EAST' })
  assert.deepEqual(tagOf('CA: Kids'), { tag: 'CA', rest: 'Kids' })
  assert.deepEqual(tagOf('24/7 MOVIES & SERIES'), { tag: '24/7', rest: 'MOVIES & SERIES' })
  assert.deepEqual(tagOf('24-7 | Comedy'), { tag: '24/7', rest: 'Comedy' })
  assert.equal(tagOf('Movies & Series'), undefined)
  assert.equal(tagOf('4K| SPORTS'), undefined)
})

// What can be skipped (core/src/lib/skips.ts): reading what Plex, Jellyfin, Emby and a file's own
// chapters say, and leaving out what can't be right.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../../core/src/lib/skips.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { tidySkips, plexSkips, jellyfinSkips, embySkips, chapterSkips } = await import(
  'data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text)
)
const T = 10_000_000

test('Plex, Jellyfin and Emby each say it in their own way', () => {
  assert.deepEqual(
    plexSkips([
      { type: 'intro', startTimeOffset: 61_500, endTimeOffset: 121_000 },
      { type: 'resume', startTimeOffset: 1 },
    ]),
    [{ kind: 'intro', from: 61.5, to: 121 }]
  )
  assert.deepEqual(
    jellyfinSkips([
      { Type: 'Outro', StartTicks: 2500 * T, EndTicks: 2600 * T },
      { Type: 'Unknown', StartTicks: 0, EndTicks: T },
    ]),
    [{ kind: 'credits', from: 2500, to: 2600 }]
  )
  assert.deepEqual(embySkips(
    [
      { MarkerType: 'IntroStart' },
      { MarkerType: 'IntroEnd', StartPositionTicks: 40 * T },
      { MarkerType: 'CreditsStart', StartPositionTicks: 2500 * T },
    ],
    2600
  ),
    [{ kind: 'intro', from: 0, to: 40 }, { kind: 'credits', from: 2500, to: 2600 }])
  for (const read of [plexSkips, jellyfinSkips, embySkips, chapterSkips]) assert.deepEqual(read(undefined), [])
})

test("a file's chapters count when their name is plain", () => {
  const ch = (title, a, b) => ({ start_time: String(a), end_time: String(b), tags: { title } })
  const list = [
    ch('Previously on Lost', 0, 40),
    ch('Opening', 60, 150),
    ch('Chapter 3', 150, 900),
    ch('The Opening Night', 900, 1000),
    ch('End Credits', 2500, 2600),
  ]
  assert.deepEqual(chapterSkips(list).map((s) => s.kind), ['recap', 'intro', 'credits'])
  assert.deepEqual(chapterSkips(list, false).map((s) => s.kind), ['credits'])
})

test('what cannot be right is left out', () => {
  const intro = (from, to) => ({ kind: 'intro', from, to })
  const credits = (from, to) => ({ kind: 'credits', from, to })
  assert.deepEqual(
    tidySkips([intro(NaN, 50), intro(10, 11), intro(0, 1500), intro(50, 20), intro(-5, 60)], 2600),
    [intro(0, 60)]
  )
  assert.deepEqual(tidySkips([credits(100, 400), credits(2500, 2597)], 2600), [{ ...credits(2500, 2597), last: true }])
  // a scene after the credits: something to skip to
  assert.deepEqual(tidySkips([credits(6000, 6300)], 6400), [credits(6000, 6300)])
  // two that overlap: the first
  assert.deepEqual(tidySkips([intro(30, 90), intro(20, 80)], 2600), [intro(20, 80)])
})

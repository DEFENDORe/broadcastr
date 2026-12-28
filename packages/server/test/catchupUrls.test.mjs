// What a playlist says of a channel, and what is made of it (core): the address of a programme in the archive, as
// Kodi's IPTV client makes it, for that is what providers write their playlists for. And what is a channel at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-catchup-')), 'lib.mjs')
buildSync({
  stdin: {
    contents: "export { catchupUrl } from './lib/catchup'\nexport { classifyM3u } from './import/classify'",
    resolveDir: fileURLToPath(new URL('../../core/src/', import.meta.url)),
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { catchupUrl, classifyM3u } = await import(pathToFileURL(out).href)

const START = Date.UTC(2026, 0, 5, 18, 30), STOP = START + 90 * 60_000, NOW = START + 2 * 3600_000
const utc = START / 1000, now = NOW / 1000
const at = (type, source, url = 'http://h/ch/index.m3u8') =>
  catchupUrl({ id: 'c', name: 'C', url, catchup: { type, days: 3, source } }, { id: 's', type: 'm3u' }, START, STOP, NOW)

test('what stands after a colon in a template: how a moment is written, or what a length is divided by', () => {
  for (const [source, is] of [
    ['?a={utc}&b=${start}&c={lutc}', `?a=${utc}&b=${utc}&c=${now}`],
    ['?a={duration}&b={duration:60}&c={offset}&d={offset:60}', '?a=5400&b=90&c=7200&d=120'],
    ['/{utc:YmdHMS}/{utcend:Y-m-d_H:M}.ts', '/20260105183000/2026-01-05_20:00.ts'],
    ['/${start:H-M}-{lutc:HM}', '/18-30-2030'],
    ['?a={duration:0}&b={unknown:1}', '?a=5400&b={unknown:1}'],
  ]) assert.equal(at('append', source, 'http://h/1'), 'http://h/1' + is, source)
  assert.equal(at('default', 'http://a/{duration:60}/{utc}.ts'), `http://a/90/${utc}.ts`)
})

test('the ways Flussonic names its archive', () => {
  for (const [type, url, is] of [
    ['flussonic', 'http://h/ch/index.m3u8', `http://h/ch/index-${utc}-5400.m3u8`],
    ['fs', 'http://h/a/ch/video.m3u8?token=x/y', `http://h/a/ch/video-${utc}-5400.m3u8?token=x/y`],
    ['flussonic', 'http://h/ch/tracks-v1a1.m3u8?t=1', 'http://h/ch/tracks-v1a1-timeshift_rel-7200.m3u8?t=1'],
    ['flussonic', 'http://h/ch/mpegts?t=1', `http://h/ch/timeshift_abs-${utc}.ts?t=1`],
    ['flussonic-ts', 'http://h/ch/mpegts', `http://h/ch/timeshift_abs-${utc}.ts`],
    ['flussonic-ts', 'http://h/ch/index.m3u8', `http://h/ch/timeshift_abs-${utc}.ts`],
    ['flussonic-hls', 'http://h/ch/index.m3u8', `http://h/ch/index-${utc}-5400.m3u8`],
    ['flussonic-hls', 'http://h/ch/', 'http://h/ch/timeshift_rel-7200.m3u8'],
    // (nothing Flussonic has: there is no archive then)
    ['flussonic', 'http://h/ch.m3u8', null],
  ]) assert.equal(at(type, undefined, url), is, `${type} ${url}`)
})

test('the live address is never given out as the archive', () => {
  for (const type of ['append', 'default', 'shift', 'timeshift', 'flussonic', 'flussonic-ts', 'xc', 'something']) {
    for (const url of ['http://h/ch/index.m3u8', 'http://h/live/u/p/1.ts', 'http://h/1', 'http://h/a/b?x=1', 'http://h/a/b.ts']) {
      assert.notEqual(at(type, undefined, url), url, `${type} ${url}`)
    }
  }
  assert.equal(at('append', undefined, 'http://h/1?k=2'), `http://h/1?k=2&utc=${utc}&lutc=${now}`)
  assert.equal(at('default', undefined, 'http://h/1'), `http://h/1?utc=${utc}&lutc=${now}`)
})

test('a channel in a folder called movies is a channel, a film there is a film', () => {
  for (const [title, url, is] of [
    ['Film Channel HD', 'http://h/movies/one/index.m3u8', 'live'],
    ['Crime TV', 'http://h/series/crime.m3u8?t=1', 'live'],
    ['A Film', 'http://h/movie/user/pass/123.m3u8', 'movie'],
    ['A Show S01E02', 'http://h/series/user/pass/123.m3u8', 'episode'],
    ['A Show', 'http://h/series/user/pass/123.m3u8', 'episode'],
    ['A Film (2020)', 'http://h/movies/a-film.m3u8', 'movie'],
    ['A Show S2003E02', 'http://h/series/a/2.m3u8', 'episode'],
    ['A Film', 'http://h/movies/a.mkv', 'movie'],
    ['A Channel', 'http://h/live/u/p/1.m3u8', 'live'],
  ]) assert.equal(classifyM3u({ title, url }), is, url)
})

// Providers name things in their own ways: the tag of a country before a channel, a quality, a season, a year, what a
// playlist says of a channel. All of it is invented here, in the ways that are seen (core src/lib, src/import).

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'bcr-others-'))
const from = (file, ...names) => `export { ${names.join(', ')} } from '${file}'`
buildSync({
  stdin: {
    contents: [
      from('../../core/src/lib/tidyName', 'tidyName', 'tagOf'),
      from('../../core/src/lib/variants', 'baseName', 'qualityOf'),
      from('../../core/src/lib/vodVersions', 'vodKey', 'displayTitle'),
      from('../../core/src/lib/util', 'parseEpisodeTitle', 'episodeAlone'),
      from('../../core/src/lib/contentFilter', 'ADULT', 'analyzeGroup', 'isSeparator'),
      from('../../core/src/lib/epgMatch', 'channelNames'),
      from('../../core/src/lib/eventName', 'eventOf'),
      from('../../core/src/lib/genre', 'kindOfCategories'),
      from('../../core/src/lib/region', 'channelCountry'),
      from('../../core/src/lib/catchup', 'catchupUrl'),
      from('../../core/src/lib/streamHeaders', 'withHeaders', 'headersIn'),
      from('../../core/src/import/M3uParser', 'M3uParser'),
      from('../../core/src/import/classify', 'classifyM3u'),
      from('../../core/src/import/xtream', 'normalizeServer', 'accepted'),
      from('./net/fetch', 'upstream'),
      from('./stream/ffmpeg', 'askingAs'),
    ].join('\n'),
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lib.mjs'), logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
const lib = await import(pathToFileURL(join(dir, 'lib.mjs')).href)
after(() => rmSync(dir, { recursive: true, force: true }))

const parse = (text) => new Promise((resolve, reject) => {
  const items = []
  const parser = new lib.M3uParser(new ReadableStream({
    start (c) { c.enqueue(new TextEncoder().encode(text)); c.close() },
  }))
  parser.on('items', (more) => { items.push(...more) })
  parser.on('error', reject)
  parser.on('done', () => resolve(items))
})

test('the tag before a channel goes, however it is set apart', () => {
  for (const name of [
    'UK| NEWS ONE', 'UK ┃ NEWS ONE', 'UK ▎NEWS ONE', 'UK ★ NEWS ONE', '★UK★ NEWS ONE', 'UK • NEWS ONE', 'UK » NEWS ONE',
    'UK： NEWS ONE', '[UK] NEWS ONE', '(UK) NEWS ONE', '{UK} NEWS ONE', '🇬🇧 NEWS ONE', '🇬🇧 UK: NEWS ONE', 'VIP UK: NEWS ONE',
    'UK 4K | NEWS ONE', 'UNITED KINGDOM| NEWS ONE', '⭐ NEWS ONE', '** NEWS ONE **',
  ]) assert.equal(lib.tidyName(name), 'NEWS ONE', name)
  assert.equal(lib.tidyName('BE-NL: NEWS ONE'), 'NEWS ONE')
  // What may be the name itself stays
  for (const name of ['TNT: Sports 1', 'MTV: Hits', 'Star Trek: Voyager', 'NBA: Lakers', '3sat', 'BBC One UK', 'UK-GOLD']) {
    assert.equal(lib.tidyName(name), name)
  }
  assert.deepEqual(
    ['UK ★ SPORTS', '🇫🇷 CINEMA', 'UK SPORTS', '[DE] NEWS', 'PPV'].map((g) => lib.tagOf(g)?.tag),
    ['UK', 'FR', 'UK', 'DE', undefined]
  )
})

test('copies of a channel are one, whatever their quality is called', () => {
  const one = lib.baseName('UK| NEWS ONE')
  for (const said of ['HD', 'FHD', 'ᶠᴴᴰ', 'Full HD', '1080p', '1080p50', '4K', 'UHD', '3840p', 'HEVC', 'LQ', '(BK)', '(H)', '(720)']) {
    assert.equal(lib.baseName(`UK| NEWS ONE ${said}`), one, said)
  }
  assert.equal(lib.qualityOf('NEWS ONE FULL-HD').label, lib.qualityOf('NEWS ONE FHD').label)
  // (the number of an event channel is not its quality)
  assert.notEqual(lib.baseName('US: PPV 240'), lib.baseName('US: PPV 480'))
  assert.notEqual(lib.baseName('UK| NEWS ONE'), lib.baseName('UK| NEWS TWO'))
})

test('a guide finds a channel under any of these names', () => {
  const [want] = lib.channelNames('News One')
  for (const name of ['UK ★ NEWS ONE FHD', '🇬🇧 News One HD', 'UK ┃ News One ᴴᴰ', 'VIP UK: News One 1080p50', 'News_One']) {
    assert.ok(lib.channelNames(name).includes(want), `${name}: ${lib.channelNames(name)}`)
  }
  assert.deepEqual(['🇫🇷 INFO', 'GER| INFO', 'UK ★ INFO', 'VIP UK | INFO'].map((name) =>
    lib.channelCountry({ name, group: '' })), ['FR', 'DE', 'GB', 'GB'])
})

test('films: tags, years and the names of files', () => {
  const film = { title: 'the harbour', year: '2021' }
  for (const name of [
    'EN ★ The Harbour (2021)', '🇬🇧 The Harbour (2021)', '┃EN┃ The Harbour [2021]', 'DEUTSCH - The Harbour {2021}',
    'NL SUB - The Harbour (2021)', 'PARAMOUNT+ - The Harbour | 2021', '★ The Harbour (2021)',
    'The.Harbour.2021.1080p.BluRay.x264-GRP', 'The_Harbour_2021',
  ]) {
    assert.deepEqual(lib.vodKey(name), lib.vodKey('The Harbour (2021)'), name)
    assert.equal(lib.displayTitle(name), 'The Harbour (2021)')
  }
  assert.equal(lib.vodKey('The Harbour (2021)').year, film.year)
  for (const name of ['WALL-E', '1984', 'Blade Runner 2049', 'NEW - Dawn', 'VIP - Dawn', 'M - Dawn', 'AI - Dawn']) {
    assert.equal(lib.displayTitle(name), name)
  }
})

test('seasons and episodes in words', () => {
  for (const said of [
    'S01E02', 'S01EP02', 'S01 EP 02', 'S 01 E 02', '1x02', '[1x02]', 'Season 1 Episode 2', '- Season 1 - Episode 2',
    'Saison 1 Épisode 2', 'Staffel 1 Folge 2', 'Temporada 1 Capítulo 2', 'T1 E2', 'Stagione 1 Episodio 2',
    'Sezon 1 Bölüm 2', '1. Sezon 2. Bölüm', 'Сезон 1 Серия 2', '1 сезон 2 серия', 'الموسم 1 الحلقة 2',
  ]) {
    const e = lib.parseEpisodeTitle(`Harbour ${said}`)
    assert.deepEqual([e?.show, e?.season, e?.episode], ['Harbour', 1, 2], said)
  }
  for (const film of ['Star Wars Episode 4', 'Harbour 1920x1080', 'Harbour Part 2', 'Se7en', 'Harbour 2024-01-05']) {
    assert.equal(lib.parseEpisodeTitle(film), null, film)
  }
  assert.deepEqual(lib.episodeAlone('Harbour Folge 12 - The Storm'),
    { show: 'Harbour', season: 1, episode: 12, rest: 'The Storm' })
})

test('groups: a country in its own words, adults in many languages, and lines that are none', () => {
  const regions = (g) => lib.analyzeGroup(g).label.split(' · ')[0]
  for (const g of ['UK| NEWS', 'UK ★ NEWS', '🇬🇧 NEWS', 'VIP UK | NEWS', '(UK) NEWS']) assert.equal(regions(g), 'UK', g)
  assert.deepEqual(['DEUTSCHLAND', 'POLSKA', 'ROMANIA', '🇯🇵 NEWS'].map(regions), ['Germany', 'Poland', 'Romania', 'Japan'])
  for (const g of ['Erwachsene', 'Для взрослых', 'للكبار', 'Yetişkin', 'FSK 18', '18 plus', '18', '🔞 Films', 'X-Rated']) {
    assert.ok(lib.ADULT.test(g), g)
  }
  for (const g of ['Essex News', 'Channel 18', 'XXL', 'Top 180', 'Sussex']) assert.ok(!lib.ADULT.test(g), g)
  for (const g of ['▬▬▬ UK ▬▬▬', '<<< UK >>>', '|-- NEWS --|', '★★★★', '##### NEWS #####']) assert.ok(lib.isSeparator(g), g)
  for (const g of ['★ NEWS', 'NEWS ONE', '** NEWS']) assert.ok(!lib.isSeparator(g), g)
})

test('when an event is, as its name says it, and nothing where that could be two days', () => {
  const now = Date.UTC(2026, 11, 10)
  const at = (name) => {
    const e = lib.eventOf(name, 'GB', now)
    return e && new Date(e.start).toISOString().slice(0, 16)
  }
  for (const name of [
    'EVENT 1: Reds vs Blues 15.12.2026 20:45', 'EVENT 1: Reds vs Blues 2026/12/15 20:45',
    'EVENT 1: Reds vs Blues Dec 15, 2026 8:45 PM', 'EVENT 1: Reds vs Blues 15 Dec 2026 20:45',
    'EVENT 1: Reds vs Blues 15/12/2026 20:45',
  ]) assert.equal(at(name), '2026-12-15T20:45', name)
  assert.equal(at('EVENT 1: Reds vs Blues 05/12/2026 20:45'), undefined)
})

test('categories of guides in other languages', () => {
  assert.deepEqual([['Фильм'], ['Spor'], ['Nieuws'], ['Dokumentarfilm'], ['Çocuk'], ['Telenovela'], ['Muzyka']].map(
    lib.kindOfCategories), ['movie', 'sports', 'news', 'docs', 'kids', 'series', 'music'])
})

test('a playlist, with what it says in the places others put it', async () => {
  const [a, b, c, d, e] = await parse(`#EXTM3U url-tvg="http://x.test/g.xml" catchup="append" catchup-days="5" catchup-source="?at={utc}"
#extinf:-1 tvg-chno="12" logo="http://x.test/a.png" group="News",One
http://x.test/1
#EXTGRP:Sport
#EXTINF:-1,tvg-id="two" group-title="",Two, too
#EXTVLCOPT:http-user-agent=A Player/1
#EXTVLCOPT:network-caching=1000
http://x.test/2
#EXTINF:-1 catchup="none" group-title="Films;New" user-agent="B",Three
http://x.test/3|Referer=http://y.test/&X-Other=no
#EXTINF:-1 tvg-id="four" group-title="News,Four
http://x.test/4
#EXTINF:-1 catchup="1" tvg-rec="2" tvg-type="tvshow",Five
#EXTHTTP:{"Origin":"http://z.test","Cookie":"no"}
http://x.test/5`)
  assert.deepEqual([a.title, a.number, a.tvgLogo, a.groupTitle], ['One', 12, 'http://x.test/a.png', 'News'])
  assert.deepEqual(a.catchup, { type: 'append', days: 5, source: '?at={utc}' })
  assert.deepEqual([b.title, b.tvgId, b.groupTitle], ['Two, too', 'two', 'Sport'])
  assert.deepEqual(lib.headersIn(b.url), { url: 'http://x.test/2', headers: { 'user-agent': 'A Player/1' } })
  assert.deepEqual([c.groupTitle, c.catchup], ['Films', undefined])
  assert.deepEqual(lib.headersIn(c.url), {
    url: 'http://x.test/3', headers: { 'user-agent': 'B', referer: 'http://y.test/' },
  })
  assert.equal(d.title, 'Four')
  assert.deepEqual([lib.classifyM3u(e), e.catchup.days], ['episode', 2])
  assert.deepEqual(lib.headersIn(e.url).headers, { origin: 'http://z.test' })
  assert.equal((await parse('#EXTINF:-1,Bare\nhttp://x.test/1')).length, 1)
  await assert.rejects(parse('<!DOCTYPE html><html></html>'), /Not a valid M3U/)
})

test('what a stream is asked for with reaches the provider, and nothing else can be put in', async () => {
  const heard = []
  const server = createServer((req, res) => { heard.push([req.url, req.headers]); res.end('ok') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const at = lib.withHeaders(`http://127.0.0.1:${server.address().port}/1.ts?a=b`, {
      'http-user-agent': 'A Player/1\r\nX-Bad: 1', referrer: 'http://y.test/', cookie: 'no',
    })
    await (await lib.upstream(at, {})).text()
    const [url, headers] = heard[0]
    assert.equal(url, '/1.ts?a=b')
    assert.deepEqual([headers['user-agent'], headers.referer, headers['x-bad'], headers.cookie],
      ['A Player/1X-Bad: 1', 'http://y.test/', undefined, undefined])
  } finally { server.close(); server.closeAllConnections() }
  const at = lib.withHeaders('http://x.test/1', { 'user-agent': 'A', referer: 'http://y.test/' })
  assert.deepEqual(lib.askingAs(['-user_agent', 'Ours', '-i', at, '-c', 'copy', 'pipe:1']),
    ['-user_agent', 'A', '-headers', 'referer: http://y.test/\r\n', '-i', 'http://x.test/1', '-c', 'copy', 'pipe:1'])
  assert.deepEqual(lib.askingAs(['-i', 'http://x.test/1#a']), ['-i', 'http://x.test/1#a'])
})

test('the archive of a channel keeps what it is asked for with, and knows more templates', () => {
  const start = Date.UTC(2026, 11, 9, 18), stop = start + 3600_000
  const get = (source, url = 'http://x.test/1', type = 'default') => lib.catchupUrl(
    { url, catchup: { type, days: 3, source } }, { type: 'm3u', timezone: 'UTC' }, start, stop, stop + 60_000)
  assert.equal(get('?from=${(b)yyyyMMddHHmmss}&to=${(e)yyyyMMddHHmmss}'),
    'http://x.test/1?from=20261209180000&to=20261209190000')
  const asked = lib.withHeaders('http://x.test/1', { referer: 'http://y.test/' })
  assert.deepEqual(lib.headersIn(get(undefined, asked, 'shift')), {
    url: `http://x.test/1?utc=${start / 1000}&lutc=${stop / 1000 + 60}`, headers: { referer: 'http://y.test/' },
  })
})

test('an Xtream server as people paste it, and the ways it says that a login is good', () => {
  for (const s of ['http://x.test:80/c/', 'http://x.test:80/get.php?username=a&password=b', 'http://x.test:80/xmltv.php?a=b']) {
    assert.equal(lib.normalizeServer(s), lib.normalizeServer('http://x.test:80'), s)
  }
  for (const ui of [{ auth: 1 }, { auth: '1' }, { auth: true }, { status: 'Active' }]) assert.ok(lib.accepted(ui))
  for (const ui of [undefined, { auth: 0 }, { auth: false }, { auth: 0, status: 'Active' }, {}, { status: 'Banned' }]) {
    assert.ok(!lib.accepted(ui))
  }
})

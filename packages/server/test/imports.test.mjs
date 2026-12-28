// What an import must not lose: who likes, watches and locked what, when a playlist's addresses change with a new
// login, and the films and shows of a provider that doesn't send its list this time. And a backup file put back
// is read from the providers at once: one list after another, not one that somebody cancelled, and all of it one
// list of what is being read in. Also which episode of a show somebody goes on with.
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7777, PROVIDER = 9971
const base = `http://127.0.0.1:${SERVER}`
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const load = async (file) => {
  const built = await esbuild.build({ entryPoints: [path(file)], bundle: true, write: false, format: 'esm' })
  return import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'))
}

let dir, server, provider, cookie = ''
/** The playlist as it is now, and what the Xtream provider does not answer */
let playlist = [], busy = new Set(), asked = 0
/** A playlist as another provider writes it, word for word (`/other.m3u`) */
let written = ''
/** The lists the Xtream provider sends with nothing in them, and the programmes in its guide */
let empty = new Set(), guide = []
/** The guide breaks off before its end */
let cut = false
/** Entries among the others that are none, or have something else where a text belongs, by the list they are in */
let odd = {}
/**
 * The lists that take their time (`/list.m3u?n=…`): how often each was asked for, how many were on their way at
 * once, and how long each takes (ms)
 */
const slow = { asked: {}, open: 0, most: 0, wait: {} }
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function until (what, fn) {
  const end = Date.now() + 20_000
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(50)
  }
}
const source = async (id) => (await api('GET', '/api/sources')).find((s) => s.id === id)
/** Reads a source again and waits until that is done */
async function read (id) {
  const was = (await source(id)).lastSync
  await api('POST', `/api/sources/${id}/refresh`)
  await until('it is read', async () => {
    const s = await source(id)
    return s.lastSync !== was && !Object.keys(await api('GET', '/api/imports')).length
  })
  return source(id)
}
const channels = async (id) => (await api('GET', '/api/channels')).filter((c) => c.sourceId === id)
const idOf = (list, name) => list.find((c) => c.name === name)?.id

function xtream (url, res) {
  const json = (x) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)) }
  const action = url.searchParams.get('action')
  if (busy.has(action)) { res.writeHead(502); res.end('busy'); return }
  if (empty.has(action)) { json([]); return }
  if (odd[action]) { json(odd[action]); return }
  const category = (name) => [{ category_id: '1', category_name: name }]
  if (!action) json({ user_info: { auth: 1, status: 'Active', max_connections: '1' }, server_info: {} })
  else if (action === 'get_live_categories') json(category('News'))
  else if (action === 'get_live_streams') json([{ stream_id: 1, name: 'One News', category_id: '1', epg_channel_id: 'one' }])
  else if (action === 'get_vod_categories') json(category('Drama'))
  else if (action === 'get_vod_streams') {
    json([1, 2, 3].map((n) => ({ stream_id: n, name: `Film ${n}`, category_id: '1' })))
  } else if (action === 'get_series_categories') json(category('Crime'))
  else if (action === 'get_series') json([{ series_id: 7, name: 'Another Show', category_id: '1' }])
  else if (action === 'get_series_info') {
    const ep = (id, season) => ({ id, season, episode_num: 1, title: `From season ${season}` })
    json({ info: {}, episodes: { 0: [ep('70', 0)], 1: [ep('71', 1)], 2: [ep('72', 0)] } })
  } else json([])
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-imports-'))
  provider = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/player_api.php') { xtream(url, res); return }
    if (url.pathname === '/guide.xml') {
      const time = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
      const all = `<tv><channel id="one"><display-name>One News</display-name></channel>${guide.map((title, n) =>
        `<programme start="${time(Date.now() + n * 3600_000)}" stop="${time(Date.now() + (n + 1) * 3600_000)}" channel="one">` +
        `<title>${title}</title></programme>`).join('')}</tv>`
      if (!cut) { res.end(all); return }
      res.writeHead(200, { 'content-length': all.length })
      res.write(all.slice(0, -20), () => setTimeout(() => res.destroy(), 200))
      return
    }
    if (url.pathname === '/other.m3u') { res.end(written); return }
    if (url.pathname !== '/list.m3u') { res.writeHead(404); res.end(); return }
    asked++
    const send = () => res.end('#EXTM3U\n' + playlist.map(({ name, group, at, says = '' }) =>
      `#EXTINF:-1 ${says} tvg-id="${group === 'News' ? name.toLowerCase() : ''}" group-title="${group}",${name}\n${at}\n`).join(''))
    const n = url.searchParams.get('n')
    if (!n) { send(); return }
    slow.asked[n] = (slow.asked[n] ?? 0) + 1
    slow.most = Math.max(slow.most, ++slow.open)
    const timer = setTimeout(send, slow.wait[n] ?? 300)
    res.on('close', () => { slow.open--; clearTimeout(timer) })
  })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server', () => fetch(base + '/api/status').then((r) => r.ok))
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
})
after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

/** The same list as it comes with another login, or from another host */
const listFor = (host, login) => [
  { name: 'First News', group: 'News', at: `http://${host}/live/${login}/101.ts` },
  { name: 'Second News', group: 'News', at: `http://${host}/live/${login}/102.ts` },
  // (two that only differ in their number)
  { name: 'Sport', group: 'Sports', at: `http://${host}/live/${login}/201.ts` },
  { name: 'Sport', group: 'Sports', at: `http://${host}/live/${login}/202.ts` },
  { name: 'A Film (2001)', group: 'Films', at: `http://${host}/movie/${login}/301.mkv` },
  { name: 'A Show S01E01', group: 'Shows', at: `http://${host}/series/${login}/401.mkv` },
  { name: 'A Show S01E02', group: 'Shows', at: `http://${host}/series/${login}/402.mkv` },
]
let list

test('a new login in a playlist: everything is still the same channel, film and episode', async () => {
  playlist = listFor('one.test', 'me/old-password')
  list = await api('POST', '/api/sources', {
    name: 'List', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`, refresh: true,
  })
  const all = async () => {
    const [film] = await api('GET', '/api/vod?kind=movie&group=all')
    const [show] = await api('GET', '/api/vod?kind=series&group=all')
    const episodes = await api('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`)
    return {
      channels: (await channels(list.id)).flatMap((c) => [c, ...c.variants ?? []].map((v) => v.id)).sort(),
      film: film.id,
      episodes: episodes.map((e) => e.id),
    }
  }
  await until('the list is in', async () => (await source(list.id)).lastSync)
  const before = await all()
  assert.equal(new Set(before.channels).size, 4)
  assert.equal(before.episodes.length, 2)
  const favourite = idOf(await channels(list.id), 'First News')
  await api('POST', '/api/favorites/toggle', { itemId: favourite, kind: 'live' })

  for (const [host, login] of [['one.test', 'me/new-password'], ['two.test', 'me/new-password'], ['one.test', 'me/old-password']]) {
    playlist = listFor(host, login)
    await read(list.id)
    assert.deepEqual(await all(), before, `${host} ${login}`)
    // (and again, with nothing changed)
    await read(list.id)
    assert.deepEqual(await all(), before, `${host} ${login}, once more`)
  }
  assert.deepEqual((await api('GET', '/api/channels?group=fav')).map((c) => c.name), ['First News'])
})

test('a source with another address or login counts as never read, so a refresh that is cut short comes again', async () => {
  const was = await source(list.id)
  assert.ok(was.lastSync)
  await api('POST', '/api/sources', { ...was, name: 'Another name' })
  assert.equal((await source(list.id)).lastSync, was.lastSync, 'its name says nothing about what was read')
  await api('POST', '/api/sources', { ...was, url: was.url + '?password=other' })
  assert.equal((await source(list.id)).lastSync, undefined)
  await api('POST', '/api/sources', was)
  await read(list.id)
})

test('a channel under another number is the same, one by another name is not', async () => {
  const was = await channels(list.id)
  const [first, second, ...rest] = listFor('one.test', 'me/old-password')
  playlist = [{ ...first, at: 'http://one.test/live/me/old-password/999.ts' }, { ...second, name: 'Cooking' }, ...rest]
  await read(list.id)
  let now = await channels(list.id)
  assert.equal(idOf(now, 'First News'), idOf(was, 'First News'))
  assert.equal(idOf(now, 'Cooking'), idOf(was, 'Second News'), 'the same address is the same channel, as before')
  playlist = [first, { ...second, name: 'Gardening', at: 'http://one.test/live/me/old-password/888.ts' }, ...rest]
  await read(list.id)
  now = await channels(list.id)
  assert.equal(idOf(now, 'First News'), idOf(was, 'First News'))
  assert.notEqual(idOf(now, 'Gardening'), idOf(was, 'Second News'), 'neither its name nor its number is known')
  // The one that was moved is listed at both places: two channels, and the one there was before stays itself
  playlist = [{ ...first, at: 'http://one.test/live/me/old-password/999.ts' }, ...rest]
  await read(list.id)
  playlist = [{ ...first, at: 'http://one.test/live/me/old-password/999.ts' }, { ...first, name: 'First News HD' }, ...rest]
  for (let i = 0; i < 2; i++) {
    await read(list.id)
    const rows = (await channels(list.id)).flatMap((c) => c.variants ?? [c]).filter((c) => /^First/.test(c.name))
    assert.equal(rows.length, 2, 'both are there')
    assert.equal(idOf(rows, 'First News'), idOf(was, 'First News'))
  }
})

test('a provider that does not send its films keeps those it had, and says so', async () => {
  const made = await api('POST', '/api/sources', {
    name: 'Busy', type: 'xtream', enabled: true, server: `http://127.0.0.1:${PROVIDER}`, username: 'u', password: 'p',
    refresh: true,
  })
  await until('it is in', async () => (await source(made.id)).lastSync)
  const groups = async (kind) =>
    (await api('GET', `/api/groups?kind=${kind}`)).filter((g) => g.key.startsWith(made.id + ':')).map((g) => [g.name, g.count])
  assert.deepEqual([await groups('movie'), await groups('series')], [[['Drama', 3]], [['Crime', 1]]])
  busy = new Set(['get_vod_streams', 'get_series', 'get_series_categories'])
  let s = await read(made.id)
  assert.deepEqual([await groups('movie'), await groups('series')], [[['Drama', 3]], [['Crime', 1]]])
  assert.match(s.status, /didn't send its movies and series/)
  assert.equal(s.incomplete, true)
  assert.deepEqual(s.catalog.map((g) => g.name).sort(), ['Crime', 'Drama', 'News'])
  busy = new Set()
  s = await read(made.id)
  assert.deepEqual([s.status, s.incomplete], [undefined, undefined])
  // Specials are no part of the first season; a show whose episodes all say "season 0" goes by its lists
  const show = (await api('GET', '/api/vod?kind=series&group=all')).find((x) => x.sourceId === made.id)
  const episodes = await api('GET', `/api/series/${encodeURIComponent(show.id)}/episodes?refresh=1`)
  assert.deepEqual(episodes.map((e) => [e.id.split(':').pop(), e.season]), [['70', 0], ['71', 1], ['72', 2]])
})

test('lists that come with nothing in them take nothing away', async () => {
  const id = (await api('GET', '/api/sources')).find((s) => s.name === 'Busy').id
  const count = async () => [
    (await channels(id)).length,
    ...await Promise.all(['movie', 'series'].map(async (kind) =>
      (await api('GET', `/api/vod?kind=${kind}&group=all`)).filter((x) => x.sourceId === id).length)),
  ]
  const had = await count()
  assert.ok(had.every((n) => n > 0), had.join())
  empty = new Set(['get_live_streams', 'get_vod_streams', 'get_series'])
  const s = await read(id)
  assert.deepEqual(await count(), had)
  assert.equal(s.incomplete, true)
  empty = new Set()
  assert.equal((await read(id)).incomplete, undefined)
  // …nor does a playlist
  const listed = (await channels(list.id)).length
  assert.ok(listed)
  const was = playlist
  playlist = []
  await api('POST', `/api/sources/${list.id}/refresh`)
  await until('it says so', async () => /nothing in it/.test((await source(list.id)).status ?? ''))
  assert.equal((await channels(list.id)).length, listed)
  playlist = was
  assert.equal((await read(list.id)).status, undefined)
})

test('one odd entry in a list costs that entry, not the list', async () => {
  const from = await api('POST', '/api/sources', {
    name: 'Odd', type: 'xtream', enabled: true, server: `http://127.0.0.1:${PROVIDER}`, username: 'me', password: 'pw',
  })
  const none = [null, 'busy', {}, { stream_id: '', name: 'No number' }, { series_id: [], name: 'No number' }]
  odd = {
    get_live_categories: [null, { category_id: 1, category_name: 24 }],
    get_live_streams: [...none, { stream_id: '5', name: 7, category_id: 1, stream_icon: ['a'], epg_channel_id: {} }],
    get_vod_streams: [...none, { stream_id: 6, name: 'Film', year: 1999, stream_icon: {}, container_extension: false }],
    get_series: [...none, { series_id: 8, name: 'Show', year: 2019, cover: [], plot: { en: 'x' } }],
    get_series_info: { info: [], episodes: { 1: [null, { id: 9, episode_num: '1', title: {}, info: [] }] } },
  }
  try {
    const now = await read(from.id)
    assert.ok(!now.incomplete, now.status)
    assert.deepEqual((await channels(from.id)).map((c) => [c.name, c.group]), [['7', '24']])
    const mine = async (kind) =>
      (await api('GET', `/api/vod?kind=${kind}&group=all`)).filter((x) => x.id.startsWith(from.id + ':'))
    assert.deepEqual((await mine('movie')).map((m) => [m.name, m.year]), [['Film', '1999']])
    const [show] = await mine('series')
    assert.equal(show.year, '2019')
    const episodes = await api('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`)
    assert.deepEqual(episodes.map((e) => e.title), ['Episode 1'])
    // (an error in place of the list is no list: what was there stays)
    odd.get_live_streams = { error: 'Too many requests' }
    assert.ok((await read(from.id)).incomplete)
    assert.equal((await channels(from.id)).length, 1)
  } finally {
    odd = {}
    await api('DELETE', `/api/sources/${from.id}`)
  }
})

test('a playlist written another way: its numbers, groups, seasons in words, and the name a guide knows', async () => {
  const at = (n) => `http://three.test/${n}`
  guide = ['Morning Report']
  // (no first line, the group a line earlier or behind the channel, and nothing that says what is an episode)
  written = [
    '#EXTINF:-1 tvg-name="One News" tvg-chno="101" group-title="UK ★ News;Public",UK ★ ONE 24 ᶠᴴᴰ', at('a'),
    '#EXTGRP:UK ★ News', '#EXTINF:-1,UK ★ TWO', '#EXTVLCOPT:http-user-agent=A Player/1', at('b'),
    '#EXTINF:-1 group-title="Shows",Harbour Staffel 1 Folge 2', at('c.mkv'),
    '#EXTINF:-1 group-title="Shows",Harbour Folge 3', '#EXTINF:-1 tvg-type="series" group-title="Shows",Harbour Folge 3', at('d'),
  ].join('\n')
  const made = await api('POST', '/api/sources', {
    name: 'Other', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/other.m3u`, refresh: true,
  })
  const epg = await api('POST', '/api/epg', { name: 'Its guide', url: `http://127.0.0.1:${PROVIDER}/guide.xml`, enabled: true })
  try {
    await until('it is in', async () => (await source(made.id)).lastSync)
    const now = await channels(made.id)
    assert.deepEqual(now.map((c) => [c.num, c.group]).sort((a, b) => a[0] - b[0]), [[1, 'UK ★ News'], [101, 'UK ★ News']])
    assert.ok(!JSON.stringify(now).includes('A Player') && !JSON.stringify(now).includes('tvgName'), 'stays on the server')
    const [show] = (await api('GET', '/api/vod?kind=series&group=all')).filter((x) => x.sourceId === made.id)
    const episodes = await api('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`)
    assert.deepEqual([show.name, episodes.map((e) => [e.season, e.episode])], ['Harbour', [[1, 2], [1, 3]]])
    const id = now.find((c) => c.num === 101).id
    await api('POST', `/api/epg/${encodeURIComponent(epg.id ?? 'x')}/refresh`).catch(() => undefined)
    await until('the guide knows it by the other name', async () =>
      JSON.stringify(await api('POST', '/api/guide/of', { channelIds: [id], ids: [id] })).includes('one'))
  } finally {
    await api('DELETE', `/api/sources/${made.id}`)
    for (const e of await api('GET', '/api/epg')) {
      if (e.name === 'Its guide') await api('DELETE', `/api/epg/${encodeURIComponent(e.id)}`)
    }
  }
})

test('a guide: the first one is kept, the next takes its place, an empty one takes nothing away', async () => {
  const found = async (q) => (await api('GET', '/api/search/programmes?q=' + encodeURIComponent(q))).map((x) => x.p.title)
  guide = ['The Quiet Café', 'Harbour Lights']
  const made = await api('POST', '/api/epg', { name: 'Guide', url: `http://127.0.0.1:${PROVIDER}/guide.xml`, enabled: true })
  const guideNow = async () => (await api('GET', '/api/epg')).find((e) => e.name === 'Guide')
  const again = async () => {
    const was = await guideNow()
    await api('POST', `/api/epg/${encodeURIComponent(was.id)}/refresh`)
    await sleep(1500)
  }
  await again()
  await until('the guide is in', async () => (await found('harbour')).length === 1)
  // By the beginnings of its words, in any order, with or without the accent
  assert.deepEqual(await found('lights harb'), ['Harbour Lights'])
  assert.deepEqual(await found('quiet café'), ['The Quiet Café'])
  assert.deepEqual(await found('harbour nothing'), [])
  guide = ['Harbour Nights']
  await again()
  await until('the new one took its place', async () => (await found('harbour')).join() === 'Harbour Nights')
  assert.deepEqual(await found('quiet'), [])
  guide = []
  await again()
  assert.deepEqual(await found('harbour'), ['Harbour Nights'])
  assert.match((await guideNow()).status ?? '', /nothing in it/, JSON.stringify([made, await guideNow()]))
  // One that breaks off takes nothing away either, and leaves nothing of itself behind
  guide = Array.from({ length: 12_000 }, (_, n) => n ? `Filler ${n}` : 'Broken Harbour')
  cut = true
  await again()
  await until('it is given up', async () => !Object.keys(await api('GET', '/api/imports')).length
    && !/nothing in it/.test((await guideNow()).status ?? ''))
  assert.deepEqual(await found('harbour'), ['Harbour Nights'])
  cut = false
})

test('a show keeps its episodes when the provider sends none this time', async () => {
  odd = { get_series: [{ series_id: 7, name: 'Lonely Show', category_id: '1' }] }
  const from = await api('POST', '/api/sources', {
    name: 'Shows', type: 'xtream', enabled: true, server: `http://127.0.0.1:${PROVIDER}`, username: 'me', password: 'pw',
  })
  await read(from.id)
  const show = (await api('GET', '/api/vod?kind=series&group=all')).find((x) => x.id.startsWith(from.id + ':'))
  const at = `/api/series/${encodeURIComponent(show.id)}/episodes`
  const were = await api('GET', at)
  assert.equal(were.length, 3)
  empty.add('get_series_info')
  try {
    await assert.rejects(api('GET', at + '?refresh=1'), /no episodes this time/)
    assert.deepEqual((await api('GET', at)).map((e) => e.id).sort(), were.map((e) => e.id).sort())
  } finally {
    empty.clear()
    odd = {}
    await api('DELETE', `/api/sources/${from.id}`)
  }
})

test('a playlist that says for how many days there is an archive, and one that says for none', async () => {
  const at = (n) => `http://one.test/live/me/pw/${n}.ts`
  playlist = [
    { name: 'None', group: 'Rec', at: at(1), says: 'tvg-rec="0"' },
    { name: 'Five', group: 'Rec', at: at(2), says: 'tvg-rec="5"' },
    { name: 'Nothing said', group: 'Rec', at: at(3) },
  ]
  const from = await api('POST', '/api/sources', {
    name: 'Rec', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`, refresh: true,
  })
  try {
    const got = await until('its channels', async () => { const l = await channels(from.id); return l.length === 3 && l })
    const days = Object.fromEntries(got.map((c) => [c.name, [c.archiveDays ?? 0, c.catchup?.type]]))
    assert.deepEqual(days, { None: [0, undefined], Five: [5, 'shift'], 'Nothing said': [0, undefined] })
  } finally {
    await api('DELETE', `/api/sources/${from.id}`)
    playlist = listFor('one.test', 'me/old-password')
  }
})

test('a backup file put back: the playlists in it are read at once', async () => {
  const file = await api('GET', '/api/backup')
  assert.ok(file.sources.find((s) => s.id === list.id).lastSync, 'it says when they were read there')
  await api('DELETE', `/api/sources/${list.id}`)
  assert.equal((await channels(list.id)).length, 0)
  asked = 0
  await api('POST', '/api/restore', file)
  await until('its channels', async () => (await channels(list.id)).length)
  assert.equal(asked, 1)
})

const slowList = (n) => ({
  id: 'slow' + n, name: 'Slow ' + n, type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u?n=${n}`,
})
const reading = async () => Object.keys(await api('GET', '/api/imports'))

test('lists that are old are read one after another, and one that somebody cancelled is left alone', async () => {
  // (a backup file put back has the timer look at what is old, as it does by itself every ten minutes)
  const putBack = (...ns) => api('POST', '/api/restore', { sources: ns.map(slowList) })
  const read = async (n) => (await source('slow' + n))?.lastSync
  slow.wait[2] = 60_000
  try {
    await putBack(1, 2, 3)
    await until('the second is being read', async () => (await reading()).includes('slow2') && slow.asked[2])
    assert.ok(await read(1), 'the first was read before it')
    assert.deepEqual([slow.asked, slow.most], [{ 1: 1, 2: 1 }, 1], 'and the third waits for it')
    // Cancelled, it is over, and the next one has its turn
    await api('POST', '/api/sources/slow2/cancel')
    await until('the third is read', () => read(3))
    assert.deepEqual(slow.asked, { 1: 1, 2: 1, 3: 1 })
    // The timer looks again: what was cancelled is still old, and is left alone all the same
    await putBack(4)
    await until('the fourth is read', () => read(4))
    await until('nothing is being read', async () => !(await reading()).length)
    await sleep(500)
    assert.deepEqual([slow.asked[2], await read(2)], [1, undefined])
    // Somebody who asks for it gets it at once
    slow.wait[2] = 0
    await api('POST', '/api/sources/slow2/refresh')
    await until('the second is read', () => read(2))
    assert.equal(slow.asked[2], 2)
  } finally {
    for (const n of [1, 2, 3, 4]) await api('DELETE', `/api/sources/slow${n}`).catch(() => undefined)
  }
})

test('what is being read in is one list: a library that has been looked through takes no playlist off it', async () => {
  const gone = new AbortController()
  const heard = []
  const events = await fetch(base + '/api/events', { headers: { cookie }, signal: gone.signal })
  void (async () => {
    let text = ''
    for await (const part of events.body.pipeThrough(new TextDecoderStream())) {
      text += part
      for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
        const m = /^data: (.*)$/m.exec(text.slice(0, i))
        if (m && JSON.parse(m[1]).type === 'imports') heard.push(Object.keys(JSON.parse(m[1]).imports))
      }
    }
  })().catch(() => undefined)
  slow.wait[5] = 60_000
  let lib
  try {
    await api('POST', '/api/sources', { ...slowList(5), refresh: true })
    await until('the playlist is being read', async () => (await reading()).includes('slow5') && slow.asked[5])
    await until('the page is told', () => heard.some((keys) => keys.includes('slow5')))
    heard.length = 0
    const folder = join(dir, 'no films yet')
    mkdirSync(folder)
    lib = await api('POST', '/api/libraries', { name: 'None', kind: 'movies', paths: [folder], enabled: true, watch: false })
    await until('the library is looked through', async () =>
      (await api('GET', '/api/libraries')).find((l) => l.id === lib.id)?.lastScan && heard.length >= 2)
    await sleep(200)
    assert.ok(heard.some((keys) => keys.includes('lib:' + lib.id)), 'the scan was told of')
    assert.deepEqual(heard.filter((keys) => !keys.includes('slow5')), [], 'and the playlist with it, every time')
    assert.deepEqual(await reading(), ['slow5'])
  } finally {
    gone.abort()
    if (lib) await api('DELETE', `/api/libraries/${lib.id}`).catch(() => undefined)
    await api('DELETE', '/api/sources/slow5').catch(() => undefined)
  }
})

test('a show goes on with the episode after the last one finished', async () => {
  const { carryOnWith, seasonsOf } = await load('../../core/src/lib/episodes.ts')
  const ep = (season, episode) => ({ id: `${season}x${episode}`, season, episode, title: '' })
  const all = [ep(0, 1), ep(2, 1), ep(1, 2), ep(1, 1)]
  const seen = (...list) => new Map(list.map(([itemId, position], updated) =>
    [itemId, { itemId, kind: 'episode', position, duration: 100, updated }]))
  const next = (...list) => { const n = carryOnWith(all, seen(...list)); return [n.episode.id, n.started] }
  assert.deepEqual(next(), ['1x1', false], 'not with the specials')
  assert.deepEqual(next(['1x1', 40]), ['1x1', true])
  assert.deepEqual(next(['1x1', 99]), ['1x2', true])
  assert.deepEqual(next(['1x2', 99]), ['2x1', true], 'into the next season')
  assert.deepEqual(next(['1x2', 99], ['1x1', 20]), ['1x1', true], 'the last one watched counts')
  assert.deepEqual(next(['2x1', 99]), ['1x1', false], 'all seen: from the beginning')
  assert.equal(carryOnWith([], new Map()), undefined)
  assert.deepEqual(seasonsOf(all), [1, 2, 0])
})

test('categories for adults are recognised however providers write them', async () => {
  const { ADULT } = await load('../../core/src/lib/contentFilter.ts')
  for (const name of [
    'Adult', 'ADULTS', 'XXX| ADULT', 'FR| ADULTES', 'ES| ADULTOS', 'Movies 18+', '18+', 'VIP +18', 'PORNO', 'Erotic',
    'DE| EROTIK', 'Érotique', 'XXX',
  ]) assert.ok(ADULT.test(name), name)
  for (const name of ['News', 'Action 2018', 'Top 180', 'Kids', 'Young Adventure', 'Canal+ 18h', 'Sports 118']) {
    assert.ok(!ADULT.test(name), name)
  }
})

// What people put right by hand about channels: a name and a picture of an admin's choosing (src/data/looks.ts),
// a guide whose times are off (src/data/guideShift.ts, import/xmltv.ts), and lists in an order of one's own
// (`setOrder` in src/data/userdata.ts).
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const dir = mkdtempSync(join(tmpdir(), 'bcr-looks-'))
const SERVER = 7791
const FILES = 9983
const base = `http://127.0.0.1:${SERVER}`
const HOUR = 3600_000
const MINUTE = 60_000
let server, files, cookie = ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function call (path, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  })
  const set = r.headers.getSetCookie()
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
  return r.json()
}
const stamp = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
/** On the hour, so that what is asked for is what was written */
const NOW = Math.floor(Date.now() / HOUR) * HOUR
const guide = (id, name, title) => `<channel id="${id}"><display-name>${name}</display-name></channel>`
  + `<programme channel="${id}" start="${stamp(NOW)}" stop="${stamp(NOW + 2 * HOUR)}"><title>${title}</title></programme>`
const PAGES = {
  '/list.m3u': `#EXTM3U url-tvg="http://127.0.0.1:${FILES}/own.xml"\n` + [
    ['US| NEWS', 'US| NEWS ONE HD', 'http://127.0.0.1/provider.png'],
    ['US| NEWS', 'US| NEWS ONE SD', ''],
    ['US| MIX', 'US| ALPHA HD', ''],
    ['US| MIX', 'US| BRAVO HD', ''],
    ['US| MIX', 'US| CHARLIE HD', ''],
    ['US| KIDS', 'US| KIDS ONE HD', ''],
    ['UK| NEWS', 'UK| NEWS ONE', 'http://127.0.0.1/other.png'],
  ].map(([group, name, logo], i) =>
    // (the two streams of NEWS ONE both keep an archive, the SD one for longer)
    `#EXTINF:-1 group-title="${group}"${logo ? ` tvg-logo="${logo}"` : ''}${i < 2 ? ` catchup="shift" catchup-days="${i ? 5 : 2}"` : ''},${name}\nhttp://127.0.0.1:${FILES}/${i}.ts\n`)
    .join(''),
  '/own.xml': `<tv>${guide('n1', 'News One', 'The news')}${guide('k1', 'Kids One', 'A cartoon')}</tv>`,
}

before(async () => {
  files = createServer((req, res) =>
    res.writeHead(PAGES[req.url] ? 200 : 404).end(PAGES[req.url])).listen(FILES, '127.0.0.1')
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data',
      join(dir, 'data')],
    { stdio: 'ignore' }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break
    await sleep(250)
  }
  await call('/api/setup', { name: 'Admin' })
  await call('/api/me/prefs', { combineVariants: true }, 'PATCH')
  source = await call('/api/sources', {
    name: 'List', type: 'm3u', url: `http://127.0.0.1:${FILES}/list.m3u`, enabled: true, refresh: true,
  })
  await read()
})
after(async () => {
  files?.close()
  await cleanUp(server, dir)
})

let source
const guideOf = async () => (await call('/api/epg')).find((e) => e.ownerSourceId === source.id)
/** Waits for the guide to be read (again, when it was read before) */
async function read (since) {
  for (let i = 0; i < 100; i++) {
    const g = await guideOf()
    if (g?.lastSync && g.lastSync !== since) return g
    await sleep(150)
  }
  assert.fail('the guide was never read')
}
const all = () => call('/api/channels?group=all')
const rowOf = async (name) => (await all()).find((c) => c.name === name)
const names = async (group = 'all') => (await call('/api/channels?group=' + encodeURIComponent(group))).map((c) => c.name)

test('a channel gets a name and a picture by hand, and is the same channel in every other way', async () => {
  const news = await rowOf('US| NEWS ONE HD')
  const ids = news.variants.map((v) => v.id)
  assert.equal(ids.length, 2)
  assert.ok(news.epgKey?.endsWith('|n1'))
  // A lock on one version holds for the channel, by what the provider calls it: also once it is called otherwise
  await call('/api/parental/pin', { pin: '1234' })
  await call('/api/parental/lock', { kind: 'channel', id: ids[1], locked: true })
  assert.equal((await rowOf('US| NEWS ONE HD')).locked, true)

  assert.match((await call('/api/manage/look', { ids, logo: 'file:///etc/passwd' })).error, /http/)
  const picture = `http://127.0.0.1:${FILES}/mine.png`
  assert.deepEqual(await call('/api/manage/look', { ids, name: ' Channel 1 ', logo: picture }), { ok: true })
  assert.equal(await rowOf('US| NEWS ONE HD'), undefined)
  const mine = await rowOf('Channel 1')
  assert.equal(mine.logo, picture)
  assert.equal(mine.given, 'US| NEWS ONE HD')
  assert.equal(mine.locked, true)
  assert.equal(mine.epgKey, news.epgKey)
  assert.deepEqual(
    mine.variants.map((v) => [v.name, v.quality, v.id]), [['Channel 1', 'HD', ids[0]], ['Channel 1', 'SD', ids[1]]]
  )
  // Found by either name, and by itself it is called the new one
  for (const q of ['channel 1', 'news one hd']) {
    assert.ok((await call('/api/search?q=' + encodeURIComponent(q))).channels.some((c) => c.id === ids[0]), q)
  }
  assert.equal((await call('/api/channels/' + encodeURIComponent(ids[1]))).name, 'Channel 1')
  // Settings → Channels says which they are, and offers the pictures of channels called the same
  const managed = await call('/api/manage/channels?show=look')
  assert.deepEqual(managed.rows.map((c) => [c.name, c.given, c.ownLogo]), [['Channel 1', 'US| NEWS ONE HD', true]])
  assert.deepEqual(managed.rows[0].versions.map((v) => v.name), ['US| NEWS ONE HD', 'US| NEWS ONE SD'])
  const offered = await call('/api/manage/pictures?id=' + encodeURIComponent(ids[0]))
  // (its provider's own among them: the way back to that one alone)
  assert.deepEqual(offered, [picture, 'http://127.0.0.1/provider.png', 'http://127.0.0.1/other.png'])

  // Kept when the playlist is read again
  const before = (await guideOf()).lastSync
  await call(`/api/sources/${source.id}/refresh`, {})
  await read(before)
  assert.equal((await rowOf('Channel 1')).logo, picture)

  // Only the name back: the picture stays. Then all of it
  await call('/api/manage/look', { ids, name: '' })
  assert.equal((await rowOf('US| NEWS ONE HD')).logo, picture)
  await call('/api/manage/look', { ids, name: 'Again' })
  await call('/api/chanprefs/reset', { what: 'look' })
  const back = await rowOf('US| NEWS ONE HD')
  assert.equal(back.logo, 'http://127.0.0.1/provider.png')
  assert.equal(back.given, undefined)
  assert.equal(back.locked, true)
  await call('/api/parental/lock', { kind: 'channel', id: ids[1], locked: false, pin: '1234' })
})

test('a guide whose times are off is moved: one channel at once, a whole guide as it is read again', async () => {
  const g = await guideOf()
  const [news, kids] = [`${g.id}|n1`, `${g.id}|k1`]
  const starts = async () => {
    const got = await call('/api/programmes', { keys: [news, kids], from: NOW - 6 * HOUR, to: NOW + 6 * HOUR })
    return [news, kids].map((k) => (got[k][0].start - NOW) / MINUTE)
  }
  assert.deepEqual(await starts(), [0, 0])
  assert.deepEqual(await call('/api/guide/shift', { epgKey: news, minutes: 60 }), { ok: true })
  assert.deepEqual(await starts(), [60, 0])
  assert.deepEqual(await call('/api/guide/shift?key=' + encodeURIComponent(news)), { minutes: 60 })
  assert.match((await call('/api/guide/shift', { epgKey: 'nobody|knows', minutes: 60 })).error, /no longer there/)
  const row = (await call('/api/manage/channels?show=guide')).rows
  // (said of every channel that has this guide channel: it is the guide's times that moved)
  assert.deepEqual(row.map((c) => [c.name, c.shift]), [['US| NEWS ONE HD', 60], ['UK| NEWS ONE', 60]])

  // Read again, it is moved as it is read
  await call(`/api/epg/${g.id}/refresh`, {})
  await read(g.lastSync)
  assert.deepEqual(await starts(), [60, 0])

  // The whole guide half an hour earlier: read again by itself, and the one channel keeps its own hour on top
  const was = (await guideOf()).lastSync
  await call('/api/epg', { ...(await guideOf()), shift: -30 })
  await read(was)
  assert.deepEqual(await starts(), [30, -30])

  // Everything on time again
  await call('/api/guide/shift', { epgKey: news, minutes: 0 })
  assert.deepEqual(await starts(), [-30, -30])
  const then = (await guideOf()).lastSync
  await call('/api/epg', { ...(await guideOf()), shift: 0 })
  await read(then)
  assert.deepEqual(await starts(), [0, 0])
  assert.equal((await guideOf()).shift, undefined)
})

test('lists in an order of one’s own: the channels of a group, Favourites, and the groups', async () => {
  const groups = async () => (await call('/api/groups?kind=live')).filter((x) => x.key.includes(':live:'))
  const mix = (await groups()).find((x) => x.name === 'US| MIX').key
  assert.deepEqual(await names(mix), ['US| ALPHA HD', 'US| BRAVO HD', 'US| CHARLIE HD'])
  const id = async (name) => (await rowOf(name)).id
  const [a, b, c] = [await id('US| ALPHA HD'), await id('US| BRAVO HD'), await id('US| CHARLIE HD')]
  // What was placed comes first, what never was after it, as the provider has it
  assert.deepEqual(await call('/api/order', { list: mix, ids: [c, a] }), { ok: true })
  assert.deepEqual(await names(mix), ['US| CHARLIE HD', 'US| ALPHA HD', 'US| BRAVO HD'])
  assert.deepEqual(await call('/api/order'), [mix])
  // (from A to Z is from A to Z all the same)
  const byName = (await call(`/api/channels?group=${encodeURIComponent(mix)}&sort=name`)).map((x) => x.name)
  assert.deepEqual(byName, ['US| ALPHA HD', 'US| BRAVO HD', 'US| CHARLIE HD'])

  // Favourites, a place at a time
  for (const x of [a, b]) await call('/api/favorites/toggle', { itemId: x, kind: 'live' })
  const favs = await names('fav')
  await call('/api/chanprefs/move', { ids: [a, b], id: b, dir: -1 })
  assert.deepEqual(await names('fav'), [...favs].reverse())

  // The groups
  const had = (await groups()).map((x) => x.name)
  const keys = (await groups()).map((x) => x.key)
  await call('/api/order', { list: 'groups:live', ids: [...keys].reverse() })
  assert.deepEqual((await groups()).map((x) => x.name), [...had].reverse())

  // Back to the provider's: a list by itself, or all the lists of channels at once
  await call('/api/order', { list: 'groups:live', ids: [] })
  assert.deepEqual((await groups()).map((x) => x.name), had)
  await call('/api/chanprefs/reset', { what: 'order' })
  assert.deepEqual(await names(mix), ['US| ALPHA HD', 'US| BRAVO HD', 'US| CHARLIE HD'])
  assert.deepEqual(await call('/api/order'), [])
  assert.match((await call('/api/order', { ids: [a] })).error, /Which list/)
})

test('names without the provider’s tag, where that is asked for: shown so, and the same channels in every other way', async () => {
  const set = (tidyNames) => call('/api/admin/settings', { tidyNames }, 'PATCH')
  const before = await rowOf('US| NEWS ONE HD')
  await set(true)
  assert.equal(await rowOf('US| NEWS ONE HD'), undefined)
  const news = await rowOf('NEWS ONE HD')
  assert.equal(news.given, 'US| NEWS ONE HD')
  assert.equal(news.epgKey, before.epgKey)
  assert.deepEqual(news.variants.map((v) => [v.name, v.quality]), [['NEWS ONE HD', 'HD'], ['NEWS ONE SD', 'SD']])
  // (two countries' channels of one name are no more one channel than before)
  assert.equal((await all()).filter((c) => c.name.startsWith('NEWS ONE')).length, 2)
  for (const q of ['news one', 'us| news']) {
    assert.ok((await call('/api/search?q=' + encodeURIComponent(q))).channels.some((c) => c.id === news.id), q)
  }
  // It is no name somebody gave it: Settings → Channels lists none, and one that is given goes before it
  assert.deepEqual((await call('/api/manage/channels?show=look')).rows, [])
  const ids = news.variants.map((v) => v.id)
  await call('/api/manage/look', { ids, name: 'Mine' })
  assert.equal((await rowOf('Mine')).given, 'US| NEWS ONE HD')
  await call('/api/manage/look', { ids, name: '' })
  await set(false)
  assert.equal((await rowOf('US| NEWS ONE HD')).given, undefined)
})

test('groups tagged alike are listed together under their tag, and other apps get them as they were', async () => {
  const listed = async () => (await call('/api/groups?kind=live'))
    .filter((x) => x.heading ? /:(tag:|rest$)/.test(x.key) : x.key.includes(':live:'))
    .map((x) => (x.heading ? `[${x.name}]` : x.name))
  assert.deepEqual(await listed(), ['US| NEWS', 'US| MIX', 'US| KIDS', 'UK| NEWS'])
  const keys = (await call('/api/groups?kind=live')).filter((x) => x.key.includes(':live:')).map((x) => x.key)
  await call('/api/admin/settings', { groupTags: true }, 'PATCH')
  // (a tag only one group has is no heading: that group is with the rest, which come last)
  assert.deepEqual(await listed(), ['[US]', 'NEWS', 'MIX', 'KIDS', '[Other groups]', 'UK| NEWS'])
  const now = (await call('/api/groups?kind=live')).filter((x) => x.key.includes(':live:'))
  assert.deepEqual(now.map((x) => x.key).sort(), [...keys].sort())
  assert.equal(now.find((x) => x.name === 'MIX').sourceName, 'US')
  await call('/api/admin/settings', { groupTags: false }, 'PATCH')
  assert.deepEqual(await listed(), ['US| NEWS', 'US| MIX', 'US| KIDS', 'UK| NEWS'])
})

test('the lineup is the server’s: an admin sets it up, everybody has it, and only Favourites are a profile’s', async () => {
  const admin = cookie
  const made = await call('/api/users', { name: 'Guest' })
  cookie = ''
  await call('/api/login', { userId: made.id, pin: '1234' })
  const guest = cookie
  const as = async (who, what) => {
    const was = cookie
    cookie = who
    try { return await what() } finally { cookie = was }
  }
  cookie = admin
  const groups = async () => (await call('/api/groups?kind=live')).filter((x) => x.key.includes(':live:'))
  const key = async (name) => (await call('/api/manage/groups?kind=live')).find((x) => x.name === name).key
  const [mix, kids] = [await key('US| MIX'), await key('US| KIDS')]
  const id = async (name) => (await rowOf(name)).id
  const [a, b, c] = [await id('US| ALPHA HD'), await id('US| BRAVO HD'), await id('US| CHARLIE HD')]

  // An admin leaves a channel and a group out, and puts a group and its channels first
  await call('/api/manage/channels', { ids: [a], hidden: true })
  await call('/api/manage/group', { id: kids, hidden: true })
  await call('/api/order', { list: mix, ids: [c, b] })
  await call('/api/order', { list: 'groups:live', ids: [mix] })
  for (const who of [admin, guest]) {
    await as(who, async () => {
      const all = await names()
      assert.deepEqual(all.slice(0, 2), ['US| CHARLIE HD', 'US| BRAVO HD'], 'every channel: group by group, in order')
      assert.ok(!all.includes('US| ALPHA HD') && !all.includes('US| KIDS ONE HD'))
      assert.deepEqual((await groups()).map((x) => x.name), ['US| MIX', 'US| NEWS', 'UK| NEWS'])
      assert.deepEqual((await call('/api/search?q=kids%20one')).channels, [])
    })
  }
  // (the IPTV Manager still lists what was left out, to bring it back)
  assert.equal((await call('/api/manage/groups?kind=live')).find((x) => x.key === kids).hidden, true)

  // Several groups at once, as the manager's "Leave all out" does
  await call('/api/manage/group', { ids: [kids, 'nothing of that name'], hidden: true })
  assert.ok(!(await call('/api/groups?kind=live')).some((x) => x.key === kids))
  await call('/api/manage/group', { ids: [kids, 'nothing of that name'], hidden: false })
  assert.ok((await call('/api/groups?kind=live')).some((x) => x.key === kids))
  // Nobody else changes it
  await as(guest, async () => {
    for (const [path, body] of [
      ['/api/manage/channels', { ids: [a], hidden: false }],
      ['/api/manage/group', { id: kids, hidden: false }],
      ['/api/order', { list: mix, ids: [b, c] }],
      ['/api/mygroups', { kind: 'live', name: 'Mine' }],
      ['/api/chanprefs/reset', { what: 'hidden' }],
    ]) assert.match((await call(path, body)).error, /admin/i, path)
    assert.match((await call('/api/manage/groups?kind=live')).error, /admin/i)
    // … but their Favourites, and the order of those, are their own
    for (const x of [b, c]) await call('/api/favorites/toggle', { itemId: x, kind: 'live' })
    assert.deepEqual(await call('/api/order', { list: 'fav', ids: [c, b] }), { ok: true })
    assert.deepEqual(await names('fav'), ['US| CHARLIE HD', 'US| BRAVO HD'])
    await call('/api/order', { list: 'fav', ids: [b, c] })
    assert.deepEqual(await names('fav'), ['US| BRAVO HD', 'US| CHARLIE HD'])
  })
  assert.ok(!(await names('fav')).includes('US| CHARLIE HD') || (await names('fav'))[0] !== 'US| CHARLIE HD')

  // Everything back
  for (const what of ['hidden', 'groups', 'order']) await call('/api/chanprefs/reset', { what })
  assert.deepEqual((await groups()).map((x) => x.name), ['US| NEWS', 'US| MIX', 'US| KIDS', 'UK| NEWS'])
  assert.ok((await names()).includes('US| ALPHA HD'))
})

test('a channel whose streams keep an archive: which of them catch-up is played from', async () => {
  const every = await call('/api/channels?group=all')
  const row = every.find((c) => c.variants && c.variants.some((v) => (v.given ?? v.name).endsWith('NEWS ONE SD')))
  const streams = await call(`/api/channels/${encodeURIComponent(row.id)}/streams`)
  const [hd, sd] = ['HD', 'SD'].map((q) => streams.find((v) => (v.given ?? v.name).endsWith('NEWS ONE ' + q)))
  assert.deepEqual([hd.keeps, sd.keeps], [2, 5])
  // What a play of the archive is fetched from, by the file its address names
  const stop = NOW - HOUR
  const from = async (id, via) => {
    const plan = await call('/api/play', { kind: 'catchup', id, start: stop - HOUR, stop, via, caps: {} })
    const u = new URL(plan.url, base).searchParams.get('u')
    return Buffer.from(u, 'base64url').toString().match(/\/(\d)\.ts/)[1]
  }
  const managed = () => call(`/api/manage/channel?id=${encodeURIComponent(hd.id)}`)
  // By itself: the stream that was asked for, as it keeps one
  assert.deepEqual([await from(hd.id), await from(sd.id)], ['0', '1'])
  assert.deepEqual([(await managed()).archiveBy, (await managed()).versions.map((v) => v.keeps)], ['auto', [2, 5]])
  // A player that changed stream says which, and it is not taken at its word for a channel that isn't one of these
  assert.equal(await from(hd.id, sd.id), '1')
  assert.equal(await from(hd.id, every.find((c) => !c.variants).id), '0')
  // An admin's choice is for every stream of the channel, until it is taken back
  await call('/api/manage/channels', { ids: [hd.id, sd.id], archive: sd.id })
  assert.deepEqual([await from(hd.id), await from(sd.id), await from(sd.id, hd.id)], ['1', '1', '0'])
  assert.deepEqual([(await managed()).archive, (await managed()).archiveBy], [sd.id, 'hand'])
  assert.ok((await call(`/api/channels/${encodeURIComponent(hd.id)}/streams`)).find((v) => v.id === sd.id).keepsFirst)
  await call('/api/manage/channels', { ids: [hd.id, sd.id], archive: null })
  assert.deepEqual([await from(hd.id), (await managed()).archiveBy], ['0', 'auto'])
})

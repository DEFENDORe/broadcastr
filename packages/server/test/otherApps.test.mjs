// broadcastr as a source for other apps (api/outputs.ts and what belongs to it): the channel numbers of the HDHomeRun
// tuner, what a kids profile and the tuner are shown, long answers, and what apps are told. A server of its own,
// bundled here, on port 7796, with a pretend provider beside it.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-otherapps-'))
const BASE = 'http://127.0.0.1:7796'
const HOUR = 3600_000
const PASSWORD = 'abcdefghijk'

let server, begun, provider, boss, kid, numberChannels
const boot = async () => {
  const { startServer } = await import(pathToFileURL(join(dir, 'index.mjs')).href)
  const started = await startServer({
    dataDir: join(dir, 'data'), host: '127.0.0.1', port: 7796, ownerName: 'Boss', webDir: join(dir, 'web'), log () {},
  })
  begun = Date.now()
  return started
}
/** (the scheduler takes its first look 3 s after the start, and would find the database closed) */
const stop = async () => {
  await new Promise((r) => setTimeout(r, Math.max(0, begun + 3500 - Date.now())))
  await server.close()
}
const channel = (id, name, group, num) =>
  server.app.db.run(
    'INSERT INTO channels (id, source_id, name, grp, stream_id, num, tvg_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'p:l:' + id, 'p', name, group, id, num, 'c' + id
  )

before(async () => {
  mkdirSync(join(dir, 'data'))
  const opts = {
    bundle: true, platform: 'node', format: 'esm', outdir: dir, outExtension: { '.js': '.mjs' }, logLevel: 'silent',
    define: { __TMDB_KEY__: '""' },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  }
  await build({
    ...opts,
    entryPoints: {
      index: join(src, 'server.ts'), numbers: join(src, 'api/channelNumbers.ts'),
      'import-worker': join(src, 'import/worker.ts'), 'backup-worker': join(src, 'backup/worker.ts'),
    },
  })
  ;({ numberChannels } = await import(pathToFileURL(join(dir, 'numbers.mjs')).href))
  provider = http.createServer((q, r) => {
    if (q.url.endsWith('/404.ts')) { r.writeHead(404); r.end(); return }
    const packets = Buffer.alloc(188 * 50, 0xff)
    for (let i = 0; i < 50; i++) packets.set([0x47, 0x1f, 0xff, 0x10], i * 188)
    r.writeHead(200, { 'content-type': 'video/mp2t' })
    const t = setInterval(() => r.write(packets), 40)
    r.on('close', () => clearInterval(t))
  })
  await new Promise((r) => provider.listen(0, '127.0.0.1', r))
  server = await boot()
  const { db, auth } = server.app
  server.app.updateSettings({ updateCheck: false, tmdbEnabled: false, backups: false, hdhrEnabled: true })
  boss = auth.users()[0]
  kid = await auth.createUser('Kid', 'user', undefined, true)
  for (const u of [boss, kid]) db.kvSet('apppw:' + u.id, PASSWORD)
  const now = Date.now()
  db.run('INSERT INTO sources (id, data) VALUES (?, ?)', 'p', JSON.stringify({
    id: 'p', name: 'Prov', type: 'xtream', enabled: true, server: `http://127.0.0.1:${provider.address().port}`,
    username: 'u', password: 'p', proxy: 'auto', lastSync: now, maxConnections: 1,
  }))
  db.run('INSERT INTO epg_sources (id, data, sort) VALUES (?, ?, 0)', 'g', JSON.stringify({
    id: 'g', name: 'G', enabled: true, order: 0, lastSync: now, url: 'http://127.0.0.1:1/x',
  }))
  for (const [i, name] of ['News', 'XXX Adult'].entries()) {
    db.run('INSERT INTO groups (id, source_id, kind, name, count, sort) VALUES (?, ?, ?, ?, ?, ?)',
      'p:live:' + name, 'p', 'live', name, 1, i)
  }
  db.run("INSERT INTO groups (id, source_id, kind, name, count, sort) VALUES ('p:movie:Films', 'p', 'movie', 'Films', 1, 0)")
  channel(1, 'Alpha', 'News', 1)
  channel(2, 'Bravo', 'News', 2)
  channel(404, 'Gone', 'News', 3)
  channel(9, 'Naughty', 'XXX Adult', 9)
  db.run("INSERT INTO guide_groups (id, kind, name, sort) VALUES ('mine', 'live', 'Mixed', 0)")
  for (const id of ['p:l:1', 'p:l:9']) db.run("INSERT INTO guide_group_items VALUES ('mine', ?, ?)", id, now)
  db.tx(() => {
    for (let i = 0; i < 2500; i++) {
      db.run('INSERT INTO movies (id, source_id, name, grp, poster, rating, stream_id, ext) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        'p:m:' + i, 'p', `Film number ${i}x`, 'Films', `http://pictures.invalid/${i}.jpg`, 7, i, 'mkv')
    }
    db.run('INSERT INTO art (id, data) VALUES (?, ?)', 'p:m:3', JSON.stringify({
      id: 'p:m:3', poster: 'https://pictures.invalid/better.jpg', cast: 'Ann, Bob', director: 'Cid', trailer: 'yt',
      runtime: 95,
    }))
    for (const c of [1, 9]) {
      db.run('INSERT INTO epg_channels (id, epg_source_id, names, display) VALUES (?, ?, ?, ?)', 'g|c' + c, 'g', '[]', 'c')
      for (let h = -6; h < 190; h += 2) {
        db.run('INSERT INTO programmes (epg_key, start, stop, title) VALUES (?, ?, ?, ?)',
          'g|c' + c, now + h * HOUR, now + (h + 2) * HOUR, 'Show & tell ' + h)
      }
    }
  })
  server.app.changed(['sources', 'epg', 'channels', 'movies', 'groups', 'art'])
})
after(async () => {
  if (server) await stop()
  provider?.closeAllConnections()
  provider?.close()
  await cleanUp(dir)
})

const ask = (path, opts = {}) => fetch(BASE + path, {
  // (no connection is kept: the server is started again in between)
  ...opts, headers: { connection: 'close' }, signal: AbortSignal.timeout(20_000),
})
const as = (user, more = '') => `username=${user}&password=${PASSWORD}${more}`
const api = async (user, more) => (await ask(`/player_api.php?${as(user, more)}`)).json()
const lineup = async () => (await ask('/hdhr/lineup.json')).json()
const numbers = async () => Object.fromEntries((await lineup()).map((c) => [c.GuideName, c.GuideNumber]))
const idOf = async (name) => (await api('boss', '&action=get_live_streams')).find((c) => c.name === name).stream_id

test('a number once given stays, and no two channels share one', () => {
  const given = new Map()
  const own = (id) => 500 + Number(id.slice(1))
  assert.equal(numberChannels([{ id: 'a1', num: 5 }, { id: 'b2', num: 5 }, { id: 'c3' }], given, own), true)
  assert.deepEqual([...given], [['a1', 5], ['b2', 502], ['c3', 503]])
  // The provider counts anew, somebody moves a group, one is hidden, and a new one comes that says it is 5
  const later = [{ id: 'd4', num: 5 }, { id: 'b2', num: 1 }, { id: 'c3', num: 2 }]
  assert.equal(numberChannels(later, given, own), true)
  assert.deepEqual([given.get('a1'), given.get('b2'), given.get('c3'), given.get('d4')], [5, 502, 503, 504])
  assert.equal(numberChannels(later, given, own), false, 'nothing new to keep')
  // Another version stands for the channel from now on: it is the same channel
  numberChannels([{ id: 'b9', variants: [{ id: 'b9' }, { id: 'b2' }] }], given, own)
  assert.deepEqual([given.get('b9'), given.has('b2')], [502, false])
  // (its own is somebody's already)
  numberChannels([{ id: 'e2' }, { id: 'f2' }], given, () => 502)
  assert.equal(new Set(given.values()).size, given.size)
})

test('the tuner has every channel, whatever the first admin hides from their own profile, and no locked one', async () => {
  const names = async () => (await lineup()).map((c) => c.GuideName).sort()
  server.app.db.run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ hideAdult: true }), boss.id)
  assert.deepEqual(await names(), ['Alpha', 'Bravo', 'Gone', 'Naughty'])
  assert.ok(!(await api('boss', '&action=get_live_streams')).some((c) => c.name === 'Naughty'), 'their own list goes by it')
  server.app.db.run('UPDATE users SET prefs = NULL WHERE id = ?', boss.id)
  const url = (await lineup()).find((c) => c.GuideName === 'Naughty').URL
  server.app.db.kvSet('parental:pin', { salt: 'x', hash: 'x' })
  server.app.db.kvSet('parental:locks', { channels: [], groups: ['p:live:XXX Adult'] })
  server.app.changed(['parental'])
  assert.deepEqual(await names(), ['Alpha', 'Bravo', 'Gone'])
  assert.equal((await fetch(url)).status, 403)
  server.app.db.run("DELETE FROM kv WHERE key LIKE 'parental:%'")
  server.app.changed(['parental'])
})

test('its numbers outlive an import that counts anew, and a restart', async () => {
  const before = await numbers()
  assert.deepEqual(before, { Alpha: '1', Bravo: '2', Gone: '3', Naughty: '9' }, "the provider's, to begin with")
  server.app.db.run('UPDATE channels SET num = num + 1')
  channel(7, 'Zero', 'News', 1)
  server.app.changed(['channels'])
  const now = await numbers()
  assert.deepEqual({ ...now, Zero: undefined }, { ...before, Zero: undefined })
  assert.equal(new Set(Object.values(now)).size, 5)
  await stop()
  server = await boot()
  assert.deepEqual(await numbers(), now)
  const guide = await (await ask('/hdhr/guide.xml')).text()
  assert.match(guide, /<channel id="1"><display-name>Alpha<\/display-name><display-name>1<\/display-name>/)
})

test('after an update from 0.2.0 the channels its tuner had keep their numbers there, and an admin is told', async () => {
  const { db, auth } = server.app
  const now = await numbers()
  const other = await auth.createUser('Den', 'user')
  // (its favourites, in its order: the second playlist counts from 1 as well, and there "1" was this one)
  db.run("UPDATE channels SET num = 1 WHERE name = 'Bravo'")
  for (const [i, name] of ['Bravo', 'Gone'].entries()) {
    const { id } = db.get('SELECT id FROM channels WHERE name = ?', name)
    db.run("INSERT INTO favorites (user_id, item_id, kind, added) VALUES (?, ?, 'live', ?)", other.id, id, i)
  }
  const asOld = (more) => {
    db.run("DELETE FROM kv WHERE key LIKE 'hdhr%'")
    const st = JSON.parse(db.get("SELECT value FROM kv WHERE key = 'serverSettings'").value)
    db.kvSet('serverSettings', { ...st, ...more })
  }
  asOld({ hdhrUserId: other.id, hdhrFavoritesOnly: true })
  await stop()
  server = await boot()
  assert.match(server.app.notice.text, /every channel/)
  // (saved without the old choice before anybody asks for the list)
  server.app.updateSettings({ hdhrTuners: 3 })
  const after = await numbers()
  assert.deepEqual(Object.keys(after).sort(), Object.keys(now).sort(), 'it has every channel')
  assert.equal(after.Bravo, '1')
  assert.equal(new Set(Object.values(after)).size, Object.keys(after).length)
  assert.equal(server.app.db.kvGet('hdhrWas'), undefined)
  // Told once: the next start says nothing any more, and changes no number
  server.app.notice.told()
  await stop()
  server = await boot()
  assert.equal(server.app.notice, undefined)
  assert.deepEqual(await numbers(), after)
})

test('a kids profile hears nothing of channels for adults, in a group an admin made neither', async () => {
  const cats = await api('kid', '&action=get_live_categories')
  assert.ok(!cats.some((c) => /adult/i.test(c.category_name)))
  const mixed = cats.find((c) => c.category_name === 'Mixed').category_id
  assert.deepEqual((await api('kid', '&action=get_live_streams&category_id=' + mixed)).map((c) => c.name), ['Alpha'])
  assert.equal((await api('boss', '&action=get_live_streams&category_id=' + mixed)).length, 2)
  const id = await idOf('Naughty')
  for (const action of ['get_short_epg', 'get_simple_data_table']) {
    assert.equal((await api('kid', `&action=${action}&stream_id=${id}`)).epg_listings.length, 0)
    assert.ok((await api('boss', `&action=${action}&stream_id=${id}`)).epg_listings.length > 0)
  }
})

test('the guide goes as far ahead as the server keeps it', async () => {
  const xml = await (await ask('/xmltv.php?' + as('boss'))).text()
  assert.ok(xml.endsWith('</tv>\n') && xml.includes('Show &amp; tell'))
  const last = [...xml.matchAll(/start="(\d{4})(\d\d)(\d\d)/g)].map((m) => Date.UTC(m[1], m[2] - 1, m[3])).sort().pop()
  assert.ok(last - Date.now() > 6 * 24 * HOUR)
})

test('the guide says the rest of a programme as other apps read it', async () => {
  const { db } = server.app
  db.run("INSERT INTO epg_channels (id, epg_source_id, names, display) VALUES ('g|c2', 'g', '[]', 'c')")
  let start = Date.now() - HOUR
  const add = (title, genre, cat, extra) => db.run(
    'INSERT INTO programmes (epg_key, start, stop, title, genre, cat, extra) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'g|c2', start, start += HOUR, title, genre, cat, JSON.stringify(extra))
  add('Told A', 'sports', 'Ligue 1', { ep: 'S2E5', repeat: true })
  add('Told B', 'movie', 'movie', { ep: 'E7' })
  add('Told C', null, 'Krimi', { ep: 'S0E3' })
  server.app.changed(['epg', 'programmes'])
  try {
    const xml = await (await ask('/xmltv.php?' + as('boss'))).text()
    const of = (title) => new RegExp(`<title>${title}</title>(.*)</programme>`).exec(xml)[1]
    const num = (system, n) => `<episode-num system="${system}">${n}</episode-num>`
    assert.equal(of('Told A'), '<category>Ligue 1</category><category>Sports</category>'
      + num('xmltv_ns', '1.4.') + num('onscreen', 'S2E5') + '<previously-shown/>')
    assert.equal(of('Told B'), '<category>movie</category>' + num('xmltv_ns', '.6.') + num('onscreen', 'E7'))
    // (a special has no number there)
    assert.equal(of('Told C'), '<category>Krimi</category>' + num('onscreen', 'S0E3'))
  } finally {
    db.run("DELETE FROM programmes WHERE epg_key = 'g|c2'")
    db.run("DELETE FROM epg_channels WHERE id = 'g|c2'")
    server.app.changed(['epg', 'programmes'])
  }
})

test('long answers are compressed for apps that take it, and only asked about, cost nothing', async () => {
  // (as it came: fetch would unpack it without a word)
  const raw = (path, method, headers) => new Promise((resolve, reject) => {
    http.request(BASE + path, { method, headers }, (r) => {
      const parts = []
      r.on('data', (d) => parts.push(d)).on('end', () => resolve({ headers: r.headers, body: Buffer.concat(parts) }))
    }).on('error', reject).end()
  })
  for (const path of ['/xmltv.php?' + as('boss'), '/get.php?' + as('boss', '&type=m3u_plus'), '/hdhr/guide.xml',
    '/player_api.php?' + as('boss', '&action=get_vod_streams')]) {
    const plain = await raw(path, 'GET', {})
    const zip = await raw(path, 'GET', { 'accept-encoding': 'gzip, deflate' })
    assert.deepEqual([plain.headers['content-encoding'], zip.headers['content-encoding']], [undefined, 'gzip'])
    assert.equal(zip.headers['content-length'], undefined, 'nobody knows it beforehand')
    assert.ok(zip.body.length < plain.body.length / 3)
    // (the guide begins at an hour that moves with the clock)
    if (!/xml/.test(path)) assert.equal(gunzipSync(zip.body).toString(), plain.body.toString())
    else assert.ok(gunzipSync(zip.body).toString().endsWith('</tv>\n'))
    const head = await raw(path, 'HEAD', { 'accept-encoding': 'gzip' })
    assert.deepEqual([head.body.length, head.headers['content-type']], [0, plain.headers['content-type']])
  }
})

test('an app that leaves in the middle of a list does the server no harm', async () => {
  await new Promise((resolve) => {
    const q = http.get(BASE + '/player_api.php?' + as('boss', '&action=get_vod_streams'), {
      headers: { 'accept-encoding': 'gzip' },
    }, (r) => r.once('data', () => { q.destroy(); resolve() }))
    q.on('error', () => {})
  })
  assert.equal((await api('boss', '')).user_info.auth, 1)
})

test('films come whole and in order, with what is known of them', async () => {
  const films = await api('boss', '&action=get_vod_streams')
  assert.equal(films.length, 2500)
  assert.deepEqual(films.map((f) => f.num), films.map((_, i) => i + 1))
  const third = films.find((f) => f.name === 'Film number 3x')
  assert.deepEqual([third.stream_icon, third.rating_5based], ['https://pictures.invalid/better.jpg', 3.5])
  assert.equal(films.find((f) => f.name === 'Film number 4x').stream_icon, 'http://pictures.invalid/4.jpg')
  const { info } = await api('boss', '&action=get_vod_info&vod_id=' + third.stream_id)
  assert.deepEqual([info.cast, info.director, info.youtube_trailer, info.duration, info.duration_secs],
    ['Ann, Bob', 'Cid', 'yt', '01:35:00', 5700])
})

test('a wrong password is a wrong password, accents and all', async () => {
  const r = await ask('/player_api.php?username=boss&password=' + encodeURIComponent('é'.repeat(PASSWORD.length)))
  assert.deepEqual([r.status, (await r.json()).user_info.auth], [200, 0])
})

test('a stream link opens no playlist that has the login for apps in it', async () => {
  const st = server.app.auth.streamToken(boss.id)
  for (const path of ['/api/out/playlist.m3u', '/api/out/guide.xml']) {
    assert.equal((await ask(`${path}?st=${st}`)).status, 404)
  }
  const list = await (await ask('/api/playlist.m3u?st=' + st)).text()
  assert.ok(list.includes('Alpha') && !list.includes(PASSWORD))
})

test('a channel plays by its short address too, a full provider says so, and the tuner is in no history', async () => {
  const [a, b] = [await idOf('Alpha'), await idOf('Bravo')]
  const urls = Object.fromEntries((await lineup()).map((c) => [c.GuideName, c.URL]))
  const watching = new AbortController()
  const on = await fetch(urls.Alpha, { signal: watching.signal })
  assert.deepEqual([on.status, on.headers.get('content-type')], [200, 'video/mp2t'])
  await on.body.getReader().read()
  assert.deepEqual(server.app.db.all('SELECT * FROM plays'), [])
  // (the same channel is shared: no second stream is needed)
  const short = new AbortController()
  const too = await fetch(`${BASE}/boss/${PASSWORD}/${a}.ts`, { signal: short.signal })
  assert.deepEqual([too.status, too.headers.get('content-type')], [200, 'video/mp2t'])
  short.abort()
  const full = await fetch(urls.Bravo)
  assert.deepEqual([full.status, full.headers.get('x-hdhomerun-error')], [503, '805 All Tuners In Use'])
  assert.equal((await full.json()).code, 'connection_limit')
  const app = await ask(`/live/boss/${PASSWORD}/${b}.ts`)
  assert.deepEqual([app.status, app.headers.get('x-hdhomerun-error')], [503, null])
  await app.text()
  assert.equal((await ask(`/boss/wrong/${a}`)).status, 401)
  watching.abort()
})

// The ids of a playlist's items (src/import/itemIds.ts, m3u.ts): favourites, locks and progress point at them, so
// they stay when every address changes with a new password, however often the list breaks off on its way here. And
// what a refresh must not take off the screen while it runs (src/import/shared.ts).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { buildSync } from 'esbuild'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bcr-ids-'))
const js = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
buildSync({
  stdin: {
    contents: `export { Db } from './db/sqlite'
      export { importM3u } from './import/m3u'
      export { importXtream, loadXtreamEpisodes } from './import/xtream'`,
    resolveDir: src,
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lib.mjs'), banner: { js }, logLevel: 'silent',
})
buildSync({
  entryPoints: [join(src, 'import/worker.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'worker.mjs'), banner: { js }, logLevel: 'silent',
})
const { Db, importM3u, importXtream, loadXtreamEpisodes } = await import(pathToFileURL(join(dir, 'lib.mjs')).href)

const LONG = 6000
/** How the provider answers: `cut` breaks off after this much of the list, `stall` sends no more after it */
let password = 'old', channels = [], cut = 0, stall = false, arrived = () => undefined, guideAt = ''
const text = () => `#EXTM3U${guideAt && ` url-tvg="${guideAt}"`}\n` + channels.map((n) =>
  `#EXTINF:-1 tvg-id="c${n}" group-title="Group ${n % 20}",Channel ${n}\nhttp://tv.example/live/me/${password}/${n}.ts\n`)
  .join('') + Array.from({ length: 60 }, (_, n) =>
  `#EXTINF:-1 group-title="Films",Film ${n} (2020)\nhttp://tv.example/movie/me/${password}/${n}.mkv\n`
  + `#EXTINF:-1 group-title="Shows",Show ${n % 6} S01E${n}\nhttp://tv.example/series/me/${password}/${n}.mkv\n`).join('')
let server, url
const dbs = []
before(async () => {
  server = createServer((req, res) => {
    const all = text()
    if (!cut) return res.end(all)
    res.writeHead(200, { 'content-length': all.length })
    res.write(all.slice(0, all.length * cut), () => { arrived(); if (!stall) setTimeout(() => res.destroy(), 100) })
  }).listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  url = `http://127.0.0.1:${server.address().port}/list.m3u`
})
after(() => {
  for (const db of dbs) db.close()
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const quiet = { progress () {}, changed () {}, patchSource () {} }
const of = (db) => new Map(['channels', 'movies'].flatMap((t) => db.all(`SELECT id, name, url FROM ${t}`))
  .concat(db.all("SELECT id, series_key || title || episode name, url FROM episodes")).map((r) => [r.id, r]))
/** A server that has read the playlist once, with the old password */
async function begun (name) {
  password = 'old'; cut = 0; stall = false
  channels = Array.from({ length: LONG }, (_, i) => i)
  const file = join(dir, name + '.db')
  const db = new Db(file)
  dbs.push(db)
  const source = { id: 's', type: 'm3u', name: 'S', url, enabled: true }
  const read = (report = quiet) => importM3u(db, source, report)
  await read()
  const first = of(db)
  assert.equal(first.size, LONG + 120)
  return { db, file, source, read, first }
}
function same (db, first, but = () => true) {
  const now = of(db)
  for (const [id, was] of first) if (but(was)) assert.equal(now.get(id)?.name, was.name, `${was.name} has another id`)
  for (const r of now.values()) assert.match(r.url, new RegExp(`/${password}/`), r.name)
  return now
}

test('with a new password everything keeps its id, also when the list broke off before, twice', async () => {
  const { db, read, first } = await begun('cut')
  password = 'new'
  for (const at of [0.7, 0.3]) {
    cut = at
    await assert.rejects(read())
    // (nothing of it is there twice, or gone, meanwhile)
    assert.deepEqual([...of(db)], [...first])
  }
  cut = 0
  await read()
  assert.equal(same(db, first).size, first.size)
  // …and with the next one, from the ids they have now
  password = 'newer'
  await read()
  assert.equal(same(db, first).size, first.size)
})

test('the guide a playlist names is the one it names now, and what was kept of an earlier one goes', async () => {
  const { db, source } = await begun('guide')
  let patch
  const read = (x) => importM3u(db, { ...source, ...x }, { ...quiet, patchSource (p) { patch = p } })
  guideAt = 'http://tv.example/xmltv.php?username=me&password=new'
  try {
    // (nothing is kept with the source, or the next password would never reach the guide)
    assert.equal((await read()).epgUrl, guideAt)
    assert.ok('epgUrl' in patch && patch.epgUrl === undefined)
    const kept = 'http://old.example/xmltv.php?username=me&password=old'
    assert.equal((await read({ epgUrl: kept })).epgUrl, guideAt)
    assert.equal(patch.epgUrl, undefined, 'one an earlier version kept is taken out')
    const chosen = 'http://elsewhere.example/my-guide.xml'
    assert.equal((await read({ epgUrl: chosen })).epgUrl, chosen)
    assert.equal(patch.epgUrl, chosen, 'one somebody chose stays')
  } finally { guideAt = '' }
})

test('…and when it was cancelled on its way', async () => {
  const { db, file, source, read, first } = await begun('cancelled')
  password = 'new'; cut = 0.8; stall = true
  const here = new Promise((r) => { arrived = r })
  const worker = new Worker(join(dir, 'worker.mjs'), { workerData: { dbPath: file, userAgent: 'test' } })
  let read80 = false
  worker.on('message', (m) => { if (m.type === 'progress' && /read/.test(m.detail ?? '')) read80 = true })
  worker.postMessage({ job: 'content', source })
  await here
  for (let i = 0; i < 100 && !read80; i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(read80)
  await worker.terminate()
  assert.deepEqual([...of(db)], [...first])
  cut = 0; stall = false
  await read()
  assert.equal(same(db, first).size, first.size)
})

test('what the provider really took out goes, and what is new is new', async () => {
  const { db, read, first } = await begun('lost')
  const gone = new Set([5, 17, 4000])
  channels = [LONG + 1, ...channels.filter((n) => !gone.has(n)), LONG + 2]
  password = 'new'
  await read()
  const lost = (r) => [...gone].some((n) => r.name === `Channel ${n}`)
  const now = same(db, first, (r) => !lost(r))
  assert.equal(now.size, first.size - gone.size + 2)
  for (const r of now.values()) assert.ok(!lost(r), r.name)
  // Lists without an order of their own are in the playlist's: what is new is in its place, not at the end
  assert.equal(db.get('SELECT name FROM channels ORDER BY rowid LIMIT 1').name, `Channel ${LONG + 1}`)
  assert.equal(db.all("SELECT * FROM groups WHERE kind = 'live'").reduce((n, g) => n + g.count, 0), channels.length)
})

test('of two channels called the same, the one that is gone gives its id to nobody', async () => {
  const { db, read, first } = await begun('twins')
  const twin = db.get("SELECT id FROM channels WHERE name = 'Channel 7'").id
  db.run("UPDATE channels SET name = 'Channel 8', grp = 'Group 8', tvg_id = 'c8' WHERE id = ?", twin)
  channels = channels.filter((n) => n !== 7)
  await read()
  assert.ok(!of(db).has(twin))
  assert.equal(of(db).get([...first].find(([, r]) => r.name === 'Channel 8')[0]).name, 'Channel 8')
})

test('while a provider is read again, its groups stay in the list with what they had', async () => {
  const db = new Db(join(dir, 'groups.db'))
  dbs.push(db)
  const cats = Array.from({ length: 30 }, (_, i) => ({ category_id: i, category_name: 'Cat ' + i }))
  const list = (n, per) => Array.from({ length: n }, (_, i) => (
    { stream_id: i, series_id: i, name: 'Name ' + i, category_id: Math.floor(i / per) }))
  let live = list(12_000, 400)
  const provider = createServer((req, res) => {
    const what = new URL(req.url, 'http://x').searchParams.get('action')
    res.end(JSON.stringify(!what ? { user_info: { auth: 1 } } : what.includes('categories') ? cats
      : what === 'get_live_streams' ? live : list(60, 2)))
  }).listen(0, '127.0.0.1')
  await new Promise((r) => provider.once('listening', r))
  const source = {
    id: 'x', type: 'xtream', name: 'X', server: 'http://127.0.0.1:' + provider.address().port, username: 'u', password: 'p',
  }
  const counts = () => db.all("SELECT count FROM groups WHERE kind = 'live' ORDER BY sort").map((g) => g.count)
  await importXtream(db, source, quiet)
  assert.deepEqual(counts(), Array(30).fill(400))
  // (the last group has nothing in it any more: that shows at the end)
  live = live.filter((s) => s.category_id !== 29)
  const meanwhile = []
  await importXtream(db, source, {
    ...quiet, changed: (tables) => { if (tables.includes('groups')) meanwhile.push(counts()) },
  })
  assert.ok(meanwhile.length > 3)
  for (const c of meanwhile.slice(0, -1)) assert.deepEqual(c, Array(30).fill(400))
  assert.deepEqual(counts(), Array(29).fill(400))
  provider.closeAllConnections()
  provider.close()
})

/** Reads these lines as a playlist, again and again: [group, title, address] */
function playlistOf (name) {
  const db = new Db(join(dir, name + '.db'))
  dbs.push(db)
  const file = join(dir, name + '.m3u')
  return {
    db,
    async read (lines) {
      writeFileSync(file, '#EXTM3U\n' + lines.map(([g, t, u]) => `#EXTINF:-1 group-title="${g}",${t}\n${u}\n`).join(''))
      await importM3u(db, { id: 's', type: 'm3u', name: 'S', enabled: true }, quiet, file)
      const shows = db.all('SELECT id, name, grp FROM series ORDER BY rowid')
      const episodes = db.all('SELECT id, series_key, url FROM episodes ORDER BY rowid')
      for (const e of episodes) assert.ok(shows.some((s) => s.id === e.series_key), 'an episode of no show')
      const of = (g, n) => shows.find((s) => s.grp === g && s.name === n)?.id
      return { shows, episodes, of, ids: (show) => episodes.filter((e) => e.series_key === show).map((e) => e.id) }
    },
  }
}
const eps = (group, show, from, to, { login = 'old', dir: at = show } = {}) => Array.from({ length: to - from + 1 }, (_, i) =>
  [group, `${show} S01E0${from + i}`, `http://tv.example/series/me/${login}/${at.length}${from + i}.mkv`])

test('a show whose group or name is another keeps its id and its episodes\u2019, however often it is read', async () => {
  const { db, read } = playlistOf('renamed')
  const was = await read([...eps('Shows', 'Alpha', 1, 4), ...eps('Shows', 'Bravos', 1, 3), ...eps('Kids', 'Dog', 1, 2)])
  const [alpha, bravos, dog] = [was.of('Shows', 'Alpha'), was.of('Shows', 'Bravos'), was.of('Kids', 'Dog')]
  const same = (now, group = 'EN | Shows', name = 'Alpha') => {
    assert.deepEqual([now.of(group, name), now.of(group, 'Bravos'), now.of('Kids', 'Dog')], [alpha, bravos, dog])
    for (const id of [alpha, bravos, dog]) assert.deepEqual(now.ids(id).slice(0, was.ids(id).length), was.ids(id))
    assert.equal(now.shows.length, 3)
  }
  // The group has another name, and there is a new episode
  const list = [...eps('EN | Shows', 'Alpha', 1, 5), ...eps('EN | Shows', 'Bravos', 1, 3), ...eps('Kids', 'Dog', 1, 2)]
  same(await read(list))
  assert.deepEqual(db.all("SELECT name, count FROM groups WHERE kind = 'series' ORDER BY name").map((g) => [g.name, g.count]),
    [['EN | Shows', 2], ['Kids', 1]])
  // …read again as it is, with a new password, and with both at once
  same(await read(list))
  const later = (group, login) => [
    ...eps(group, 'Alpha', 1, 5, { login }), ...eps(group, 'Bravos', 1, 3, { login }), ...eps('Kids', 'Dog', 1, 2, { login }),
  ]
  same(await read(later('EN | Shows', 'new')))
  same(await read(later('Series', 'newer')), 'Series')
  same(await read(later('Series', 'newer')), 'Series')
  // The show itself is called something else
  same(await read(later('Series', 'newer').map(([g, t, u]) => [g, t.replace('Alpha', 'Alpha (US)'), u])), 'Series', 'Alpha (US)')
  // …and all is as it was in the beginning
  same(await read(later('Shows', 'newer')), 'Shows')
})

test('a show gives its id to no other: a new one in its old group is new, and in doubt nothing is carried', async () => {
  const { read } = playlistOf('doubt')
  const was = await read([...eps('A', 'Alpha', 1, 4), ...eps('A', 'Bravos', 1, 4)])
  const [alpha, bravos] = [was.of('A', 'Alpha'), was.of('A', 'Bravos')]
  // Alpha moved to B, and A has another Alpha now
  const list = [...eps('B', 'Alpha', 1, 4), ...eps('A', 'Bravos', 1, 4)]
  assert.equal((await read(list)).of('B', 'Alpha'), alpha)
  const two = [...eps('A', 'Alpha', 1, 4, { dir: 'something else' }), ...list]
  let now = await read(two)
  const other = now.of('A', 'Alpha')
  assert.deepEqual([now.of('B', 'Alpha'), now.of('A', 'Bravos'), now.shows.length], [alpha, bravos, 3])
  assert.notEqual(other, alpha)
  assert.deepEqual([now.ids(alpha).length, now.ids(other).length], [4, 4])
  now = await read(two)
  assert.deepEqual([now.of('B', 'Alpha'), now.of('A', 'Alpha')], [alpha, other])
  // Other episodes: another show, and one in place of two is neither of them
  now = await read([...eps('C', 'Delta', 1, 4, { dir: 'nothing like it' })])
  assert.deepEqual([now.shows.length, [alpha, bravos, other].includes(now.shows[0].id)], [1, false])
  const pair = playlistOf('pair')
  const before = await pair.read([...eps('A', 'Alpha', 1, 2), ...eps('A', 'Bravos', 1, 2)])
  const mixed = [...eps('A', 'Alpha', 1, 2), ...eps('A', 'Bravos', 1, 2)].map(([, t, u], i) => ['A', `Both S01E0${i + 1}`, u])
  const after = await pair.read(mixed)
  assert.ok(!before.shows.some((s) => s.id === after.shows[0].id))
  assert.equal(after.episodes.length, 4)
})

test('what an Xtream provider says of years and seasons, however it writes them', async () => {
  let episodes
  const films = [['2019-05-01', 'A'], ['01/05/2019', 'B'], [2019, 'C'], ['May 2019', 'D'], ['0000-00-00', 'E (2019)'], ['N/A', 'F']]
  const provider = createServer((req, res) => {
    const what = new URL(req.url, 'http://x').searchParams.get('action')
    res.end(JSON.stringify(!what ? { user_info: { auth: 1 } } : what === 'get_series_info' ? { episodes }
      : what === 'get_vod_streams' ? films.map(([year, name], i) => ({ stream_id: i + 1, name, year }))
        : what === 'get_series' ? films.map(([releaseDate, name], i) => ({ series_id: i + 1, name, releaseDate })) : []))
  }).listen(0, '127.0.0.1')
  await new Promise((r) => provider.once('listening', r))
  const db = new Db(join(dir, 'odd.db'))
  dbs.push(db)
  const source = {
    id: 'x', type: 'xtream', name: 'X', server: 'http://127.0.0.1:' + provider.address().port, username: 'u', password: 'p',
  }
  try {
    await importXtream(db, source, quiet)
    for (const table of ['movies', 'series']) {
      assert.deepEqual(db.all(`SELECT year FROM ${table} ORDER BY name`).map((r) => r.year),
        ['2019', '2019', '2019', '2019', '2019', null], table)
    }
    const seasons = async (lists) => {
      let id = 0
      episodes = lists.map((l) => l.map((season) => ({ id: ++id, episode_num: id, title: 'T' + id, season })))
      const show = { id: 'x:s:1', sourceId: 'x', name: 'A', seriesId: 1 }
      assert.equal(await loadXtreamEpisodes(db, source, show), true, 'others than before')
      assert.equal(await loadXtreamEpisodes(db, source, show), false, 'the same again')
      return db.all('SELECT season FROM episodes WHERE series_key = ? ORDER BY episode', show.id).map((e) => e.season)
    }
    assert.deepEqual(await seasons([[0], [1, 1], [2]]), [0, 1, 1, 2], 'the first list is the specials')
    assert.deepEqual(await seasons([[1, 1], [2]]), [1, 1, 2])
    assert.deepEqual(await seasons([[0], [0]]), [1, 2], 'all say 0, which says nothing')
    assert.deepEqual(await seasons([[0], ['1']]), [0, 1])
  } finally {
    provider.closeAllConnections()
    provider.close()
  }
})

// A library that was read by an earlier version, whose file names are read better now (src/library/carry.ts): what
// people have of its titles stays with them, and no file is looked into again. And what a scan makes of links, copied
// discs, recycle bins and folders that two libraries share. The real code and a real database; no ffprobe.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-carry-'))
const out = join(dir, 'carry.mjs')
buildSync({
  stdin: {
    contents: `export { MediaLibrary } from './library/library'; export { Db } from './db/sqlite'
      export { Outputs } from './api/outputs'
      export { hash } from '@broadcastr/core/lib/util'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { MediaLibrary, Outputs, Db, hash } = await import(pathToFileURL(out).href)

const db = new Db(join(dir, 'test.db'))
const app = {
  db, settings: { tmdbEnabled: true, tmdbKey: 'key', tmdbApi: '' }, log () {}, changed () {}, reads () {},
  importsChanged () {}, auth: { sign: () => 'signed' }, onNumbersMoved () {}, onSettings () {},
}
const library = new MediaLibrary(app, {})
let probed = [], now = 0, most = 0
library.probe = async (path) => {
  probed.push(path)
  most = Math.max(most, ++now)
  await new Promise((r) => setTimeout(r, 5))
  now--
  return { duration: 100, video: { codec: 'h264' } }
}
after(() => { library.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })

const put = (root, files) => {
  for (const f of files) {
    mkdirSync(dirname(join(dir, root, f)), { recursive: true })
    writeFileSync(join(dir, root, f), f)
  }
}
const add = (id, kind, root) => db.run('INSERT INTO libraries (id, data) VALUES (?, ?)', id, JSON.stringify({
  id, name: id, kind, paths: [join(dir, root)], enabled: true, watch: false,
}))
const films = (id) => db.all('SELECT name FROM movies WHERE source_id = ? ORDER BY name', 'lib:' + id).map((m) => m.name)

/** The episodes as the last version had them: a show was the first folder, whatever that was */
const BEFORE = [
  ['Severance.S01.1080p/Severance.S01E01.mkv', 'Severance S01', 1, 1],
  ['Severance.S02.1080p/Severance.S02E01.mkv', 'Severance S02', 2, 1],
  ['Kids/Bluey/Season 1/Bluey - S01E01.mkv', 'Kids', 1, 1],
  ['Kids/Peppa Pig/Season 1/Peppa Pig - S01E01.mkv', 'Kids', 1, 1],
  ['Show/Season 2/Show - 05 - Title.mkv', 'Show', 1, 0],
  ['The.Wire/Season 1/The.Wire.S01E01.mkv', 'The', 1, 1],
]
const oldShow = (rel) => `lib:tv:s:${hash(rel.split('/')[0].toLowerCase())}`
const oldId = (rel) => `${oldShow(rel)}:${hash(rel)}`

function asBefore () {
  put('tv', BEFORE.map(([rel]) => rel))
  add('tv', 'tv', 'tv')
  db.run("INSERT INTO users (id, name, created) VALUES ('u', 'U', 1)")
  db.run("INSERT INTO guide_groups (id, kind, name, sort) VALUES ('g', 'series', 'Mine', 0)")
  BEFORE.forEach(([rel, name, season, episode], i) => {
    const show = oldShow(rel), id = oldId(rel), path = join(dir, 'tv', rel), st = statSync(path)
    db.run("INSERT OR IGNORE INTO series (id, source_id, name, grp) VALUES (?, 'lib:tv', ?, 'tv')", show, name)
    db.run('INSERT INTO episodes (id, series_key, season, episode, title, duration, extra) VALUES (?, ?, ?, ?, ?, 42, ?)',
      id, show, season, episode, 'x', JSON.stringify({ path, media: { duration: 42 } }))
    db.run('INSERT INTO library_files (path, library_id, item_id, kind, size, mtime) VALUES (?, ?, ?, ?, ?, ?)',
      path, 'tv', id, 'episode', st.size, Math.round(st.mtimeMs))
    db.run("INSERT INTO progress (user_id, item_id, kind, position, duration, updated) VALUES ('u', ?, 'episode', ?, 100, 1)",
      id, i + 1)
    db.run(`INSERT INTO plays (id, user_id, kind, item_id, group_id, title, started, updated, seconds)
      VALUES (?, 'u', 'episode', ?, ?, 'x', 1, 1, 1)`, 'p' + i, id, show)
    db.run("INSERT OR IGNORE INTO favorites (user_id, item_id, kind, added) VALUES ('u', ?, 'series', 7)", show)
    db.run("INSERT OR IGNORE INTO guide_group_items (group_id, item_id, added) VALUES ('g', ?, 1)", show)
    db.run('INSERT OR IGNORE INTO out_ids (item_id) VALUES (?)', show)
    db.run('INSERT OR IGNORE INTO followed (id, data) VALUES (?, ?)', show,
      JSON.stringify({ id: show, known: episode ? [`${season}x${episode}`] : [], news: [], looked: 0 }))
  })
  const art = (rel, a) => db.run('INSERT INTO art (id, data) VALUES (?, ?)', oldShow(rel), JSON.stringify({ id: oldShow(rel), ...a }))
  art(BEFORE[0][0], { tmdbId: 1, title: 'Something else', cert: 'TV-MA' })
  art(BEFORE[1][0], { tmdbId: 2, manual: 2, title: 'Severance' })
  art(BEFORE[2][0], { tmdbId: 3, manual: 3, title: 'Bluey' })
  art(BEFORE[4][0], { tmdbId: 4, title: 'Show' })
  art(BEFORE[5][0], { tmdbId: 5, title: 'The', cert: 'TV-MA' })
}

test('names read better than before: what is known of the titles goes with them', async () => {
  asBefore()
  const fresh = []
  library.afterScan = (id, titles) => fresh.push(titles?.size)
  // (other apps have been given numbers for the shows, and are here while the names are read again)
  const outputs = new Outputs(app, {})
  const show = oldShow(BEFORE[5][0]), numbers = new Set([outputs.num(show)])
  await library.scan('tv', true)
  assert.deepEqual(probed, [], 'no file is looked into again')
  const shows = db.all('SELECT id, name FROM series ORDER BY name')
  assert.deepEqual(shows.map((s) => s.name), ['Bluey', 'Peppa Pig', 'Severance', 'Show', 'The Wire'])
  const idOf = Object.fromEntries(shows.map((s) => [s.name, s.id]))
  const seen = db.all(`SELECT s.name, e.season, e.episode, e.duration, p.position FROM progress p
    JOIN episodes e ON e.id = p.item_id JOIN series s ON s.id = e.series_key ORDER BY p.position`)
  assert.deepEqual(seen.map((r) => `${r.position} ${r.name} ${r.season}x${r.episode} ${r.duration}`), [
    '1 Severance 1x1 42', '2 Severance 2x1 42', '3 Bluey 1x1 42', '4 Peppa Pig 1x1 42', '5 Show 2x5 42', '6 The Wire 1x1 42',
  ])
  assert.equal(db.get('SELECT count(*) n FROM plays p JOIN episodes e ON e.id = p.item_id AND e.series_key = p.group_id').n, 6)
  for (const table of ['favorites', 'guide_group_items']) {
    assert.deepEqual(
      db.all(`SELECT item_id FROM ${table}`).map((r) => r.item_id).sort(), Object.values(idOf).sort(), table
    )
  }
  // (a number other apps know leads to a show that is there)
  assert.equal(db.get('SELECT count(*) n FROM out_ids WHERE item_id NOT IN (SELECT id FROM series)').n, 0)
  assert.ok(numbers.has(outputs.num(idOf['The Wire'])), 'the show keeps its number in other apps, at once')
  assert.equal(outputs.idOf([...numbers][0]), idOf['The Wire'])
  // One that is in the database and not known here is no reason to fail, and nor is a list with one that can't be
  db.run("INSERT INTO out_ids (n, item_id) VALUES (900, 'x')")
  assert.equal(outputs.num('x'), 900)
  await assert.rejects(outputs.numberAll(['new', null]))
  assert.equal(outputs.num('new'), db.get("SELECT n FROM out_ids WHERE item_id = 'new'").n)
  db.run("DELETE FROM out_ids WHERE item_id IN ('x', 'new')")
  const art = (name) => {
    const r = db.get('SELECT data FROM art WHERE id = ?', idOf[name])
    const { id, ...a } = r ? JSON.parse(r.data) : {}
    return a
  }
  // A match chosen by hand stays: of a folder of several shows, with the one it is of
  assert.deepEqual(art('Severance'), { tmdbId: 2, manual: 2, title: 'Severance' })
  assert.deepEqual(art('Bluey'), { tmdbId: 3, manual: 3, title: 'Bluey' })
  assert.deepEqual(art('Peppa Pig'), {})
  // One found by a wrong name is looked for again; the age rating stays until then, and one with the same name keeps it
  assert.deepEqual(art('The Wire'), { cert: 'TV-MA' })
  assert.equal(art('Show').tmdbId, 4)
  // An episode with another number is no news
  const known = (name) => JSON.parse(db.get('SELECT data FROM followed WHERE id = ?', idOf[name]).data).known.sort()
  assert.deepEqual([known('Severance'), known('Show')], [['1x1', '2x1'], ['2x5']])
  for (const table of ['art', 'followed']) {
    assert.equal(db.get(`SELECT count(*) n FROM ${table} WHERE id NOT IN (SELECT id FROM series)`).n, 0, table)
  }
  assert.equal(fresh.length, 1)
  // Once is enough
  await library.scan('tv', true)
  assert.equal(fresh.length, 1)
})

test('a file that cannot be looked at just now is read again when it is back', async () => {
  db.run('DELETE FROM library_names WHERE library_id = ?', 'tv')
  const count = () => db.get(`SELECT count(*) n FROM library_files f WHERE library_id = 'tv'
    AND NOT EXISTS (SELECT 1 FROM library_names n WHERE n.library_id = 'tv' AND n.path = f.path)`).n
  rmSync(join(dir, 'tv', 'The.Wire'), { recursive: true })
  mkdirSync(join(dir, 'tv', 'The.Wire', 'Season 1'), { recursive: true })
  symlinkSync(join(dir, 'nowhere.mkv'), join(dir, 'tv', BEFORE[5][0]))
  await library.scan('tv', true)
  assert.equal(count(), 1, 'the one that could not be looked at waits')
  assert.equal(db.get("SELECT count(*) n FROM series WHERE name = 'The Wire'").n, 1)
})

test('films in folders by year are read for themselves, and one renamed so is matched anew unless by hand', async () => {
  put('films', ['1999/The Matrix.mkv', '1999/Fight Club (1999).mkv', 'Blade Runner 2049 (2017).mkv', 'Mine (2001).mkv'])
  add('films', 'movies', 'films')
  await library.scan('films')
  assert.deepEqual(films('films'), ['Blade Runner 2049', 'Fight Club', 'Mine', 'The Matrix'])
  // As the last version had them
  const id = (name) => db.get('SELECT id FROM movies WHERE name = ?', name).id
  const ids = [id('The Matrix'), id('Blade Runner 2049'), id('Mine')]
  db.run('UPDATE movies SET name = ? WHERE id = ?', '1999', ids[0])
  db.run('UPDATE movies SET name = ?, year = ? WHERE id = ?', 'Blade Runner', '2049', ids[1])
  db.run('UPDATE movies SET name = ? WHERE id = ?', 'Wrong', ids[2])
  for (const x of ids) {
    db.run('INSERT INTO art (id, data) VALUES (?, ?)', x, JSON.stringify({
      id: x, tmdbId: 78, title: 'Blade Runner', poster: 'p', ...(x === ids[2] ? { manual: 78, alone: true } : {}),
    }))
  }
  db.run("DELETE FROM library_names WHERE library_id = 'films'")
  probed = []
  await library.scan('films', true)
  assert.deepEqual(probed, [])
  assert.deepEqual(films('films'), ['Blade Runner 2049', 'Fight Club', 'Mine', 'The Matrix'])
  const art = (x) => JSON.parse(db.get('SELECT data FROM art WHERE id = ?', x).data)
  assert.deepEqual([art(ids[0]), art(ids[1])], [{ id: ids[0] }, { id: ids[1] }])
  assert.equal(art(ids[2]).manual, 78)
  // An .nfo that comes later says which film it is: nothing of the other one stays
  db.run('UPDATE art SET data = ? WHERE id = ?', JSON.stringify({ id: ids[0], tmdbId: 1, title: 'No', poster: 'p' }), ids[0])
  writeFileSync(join(dir, 'films/1999/The Matrix.nfo'), '<movie><title>The Matrix</title><tmdbid>603</tmdbid></movie>')
  db.run("UPDATE library_files SET size = 0 WHERE library_id = 'films'")
  await library.scan('films')
  assert.deepEqual(art(ids[0]), { id: ids[0], tmdbId: 603 })
})

test('a folder in two libraries is looked into once for each, not at every scan', async () => {
  put('both', ['A Film (2001).mkv', 'Show/Season 1/Show - S01E01.mkv'])
  add('b1', 'movies', 'both')
  add('b2', 'tv', 'both')
  probed = []
  for (let i = 0; i < 3; i++) { await library.scan('b1', true); await library.scan('b2', true) }
  assert.equal(probed.length, 4)
})

test('links are followed, but never round in circles, and what one leads to twice is there once', async () => {
  put('elsewhere', ['Linked Film (2001).mkv', 'More/Another Film (2002).mkv'])
  put('links', ['Real Film (2003).mkv', 'Sorted/One (2004).mkv'])
  const at = (p) => join(dir, 'links', p)
  symlinkSync(join(dir, 'elsewhere', 'Linked Film (2001).mkv'), at('Linked Film (2001).mkv'))
  symlinkSync(join(dir, 'elsewhere', 'More'), at('More'))
  symlinkSync(at('Sorted'), at('By Year'))
  symlinkSync(at('.'), at('Sorted/Round'))
  symlinkSync(join(dir, 'elsewhere'), join(dir, 'elsewhere', 'More', 'Up'))
  add('links', 'movies', 'links')
  await library.scan('links')
  const all = ['Another Film', 'Linked Film', 'One', 'Real Film']
  assert.deepEqual([...new Set(films('links'))], all)
  assert.equal(films('links').filter((n) => n === 'One').length, 1)
  assert.ok(films('links').length <= 6, 'and it came to an end')
  // The drive they lead to is off
  rmSync(join(dir, 'elsewhere'), { recursive: true })
  await library.scan('links', true)
  assert.deepEqual([...new Set(films('links'))], all)
})

test('what was thrown away is no film, and a copied disc is one', async () => {
  put('odd', [
    '#recycle/Old Film (2001).mkv', '$RECYCLE.BIN/S-1-5/$RABC.mkv', 'Blu (1999)/BDMV/STREAM/00001.m2ts',
    'Blu (1999)/BDMV/STREAM/00002.m2ts', 'Dvd (1998)/VIDEO_TS/VIDEO_TS.VOB', 'Dvd (1998)/VIDEO_TS/VTS_01_0.VOB',
    'Dvd (1998)/VIDEO_TS/VTS_01_1.VOB', 'Dvd (1998)/VIDEO_TS/VTS_02_1.VOB', 'Dvd (1998)/VIDEO_TS/VTS_02_2.VOB',
  ])
  writeFileSync(join(dir, 'odd/Blu (1999)/BDMV/STREAM/00002.m2ts'), 'x'.repeat(500))
  add('odd', 'movies', 'odd')
  await library.scan('odd')
  assert.deepEqual(films('odd'), ['Blu', 'Dvd'])
  const files = db.all("SELECT json_extract(extra, '$.path') p FROM movies WHERE source_id = 'lib:odd' ORDER BY name")
  // (of the disc the longest piece, of the DVD the first part of the longest film)
  assert.deepEqual(files.map((f) => basename(f.p)), ['00002.m2ts', 'VTS_02_1.VOB'])
})

test('several files are looked into at a time, and one at a time while something plays', async () => {
  put('many', Array.from({ length: 12 }, (_, i) => `Film ${i} (2001).mkv`))
  add('many', 'movies', 'many')
  most = 0; probed = []
  await library.scan('many')
  assert.equal(probed.length, 12)
  assert.equal(new Set(probed).size, 12)
  assert.ok(most <= 4)
  library.busy = () => true
  db.run("UPDATE library_files SET size = 0 WHERE library_id = 'many'")
  most = 0
  await library.scan('many')
  assert.equal(most, 1)
  assert.equal(films('many').length, 12)
})

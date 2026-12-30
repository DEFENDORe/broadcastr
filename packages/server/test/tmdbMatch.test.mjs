// Which of TMDB's films a title is (src/data/meta.ts): by its name and its year, never one of another year, and never
// against what somebody chose. And what a season marked as seen leaves to go on with (src/data/userdata.ts).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-match-'))
const out = join(dir, 'match.mjs')
buildSync({
  stdin: {
    contents: `export { Meta } from './data/meta'; export { UserData } from './data/userdata'
      export { Picks } from './data/picks'; export { Db } from './db/sqlite'
      export { toEpisode, toMovie, toSeries } from './db/rows'
      export { carryOnWith } from '@broadcastr/core/lib/episodes'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { Meta, UserData, Picks, Db, toEpisode, toMovie, toSeries, carryOnWith } = await import(pathToFileURL(out).href)

const db = new Db(join(dir, 'test.db'))
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
const app = {
  db, versions: {}, events: { send () {} }, settings: { tmdbEnabled: true, tmdbKey: 'key', tmdbApi: '' }, log () {},
  changed () {}, v: () => '', source () {}, auth: { user () {} },
}
const get = (table, make) => (id) => {
  const r = db.get(`SELECT * FROM ${table} WHERE id = ?`, id)
  return r && make(r)
}
const queries = {
  movie: get('movies', toMovie), series: get('series', toSeries), episode: get('episodes', toEpisode),
  episodes: (key) => db.all('SELECT * FROM episodes WHERE series_key = ?', key).map(toEpisode),
  copies: { named: (kind, x) => x },
  catalog: { enabledIds: () => ['lib:a'] },
}
const meta = new Meta(app, queries)
const FILMS = [
  [78, 'Blade Runner', 1982], [335984, 'Blade Runner 2049', 2017], [297762, 'Wonder Woman', 2017],
  [464052, 'Wonder Woman 1984', 2020], [13282, 'Death Race', 2008], [11282, 'Death Race 2000', 1975],
  [194, 'Amélie', 2001, "Le Fabuleux Destin d'Amélie Poulain"], [5, 'The Stranger', 1946],
].map(([id, title, year, original]) => ({ id, title, release_date: `${year}-05-01`, original_title: original ?? title }))
let down = false
meta.tmdb.get = async (path, params = {}) => {
  if (down) throw new Error('TMDB HTTP 503')
  if (!path.startsWith('/search/')) return FILMS.find((f) => path.endsWith('/' + f.id))
  const words = params.query.toLowerCase()
  return { results: FILMS.filter((f) =>
    [f.title, f.original_title].some((t) => t.toLowerCase().includes(words))
    && (!params.year || f.release_date.startsWith(params.year))) }
}
let n = 0
const found = async (name, year, art = {}) => {
  const id = 'm' + ++n
  return meta.withTmdb('movie', { id, name, year, sourceId: 'lib:a', group: '' }, { id, ...art })
}

test('a title is the film of its year, also when it has a year in it', async () => {
  for (const [name, year, id] of [
    ['Blade Runner', '1982', 78], ['Blade Runner 2049', '2017', 335984], ['EN - Blade Runner 2049', undefined, 335984],
    ['Wonder Woman 1984', '2020', 464052], ['Wonder Woman', '1984', 464052],
    ['|EN| Wonder Woman 1984 4K', undefined, 464052], ['Wonder Woman (2017)', undefined, 297762],
    ['Death Race 2000', undefined, 11282], ['Death Race', '2009', 13282],
    ["Le Fabuleux Destin d'Amélie Poulain", '2001', 194],
    // (another film of that name, from another time, is not it)
    ['The Stranger', '2022', undefined],
  ]) assert.equal((await found(name, year)).tmdbId, id, `${name} ${year}`)
})

test('a match chosen by hand is that film or nothing, whatever TMDB does', async () => {
  down = true
  const cur = { tmdbId: 335984, manual: 335984 }
  assert.deepEqual(await found('Blade Runner', '1982', cur), { id: 'm' + n, ...cur })
  // (also an id nobody chose: it is asked for again, not looked for by a name)
  assert.equal((await found('Blade Runner', '1982', { tmdbId: 335984 })).title, undefined)
  down = false
  assert.equal((await found('Blade Runner', '1982', cur)).title, 'Blade Runner 2049')
})

test('what TMDB said goes in time, but a title of its own stays one', () => {
  const art = { id: 'own', tmdbId: 5, manual: 5, alone: true }
  db.run('INSERT INTO art (id, data) VALUES (?, ?)', 'own', JSON.stringify({ ...art, title: 'Old', tmdb: 1 }))
  meta.forgetOld()
  assert.deepEqual(meta.art('own'), art)
})

test('films that were given one of another year are looked up anew, once', () => {
  const put = (id, name, year, art) => {
    db.run("INSERT INTO movies (id, source_id, name, grp, year) VALUES (?, 'x', ?, 'g', ?)", id, name, year)
    db.run('INSERT INTO art (id, data) VALUES (?, ?)', id, JSON.stringify({ id, ...art }))
  }
  db.run("DELETE FROM kv WHERE key = 'yearsDoubted'")
  put('w1', 'Wonder Woman 1984', null, { tmdbId: 297762, title: 'Wonder Woman', year: '2017', cert: 'PG-13' })
  put('w2', 'Wonder Woman 1984', '2020', { tmdbId: 464052, title: 'Wonder Woman 1984', year: '2020' })
  put('w3', 'Blade Runner 2049', null, { tmdbId: 78, title: 'Blade Runner', year: '1982' })
  put('w4', 'Heat (1995)', null, { tmdbId: 9, title: 'Heat', year: '1996' })
  put('w5', 'Heat (1995)', null, { tmdbId: 9, title: 'Heat', year: '2013', manual: 9 })
  meta.forgetOld()
  assert.deepEqual(['w1', 'w2', 'w3', 'w4', 'w5'].map((id) => meta.art(id).tmdbId), [undefined, 464052, undefined, 9, 9])
  assert.equal(meta.art('w1').cert, 'PG-13')
})

test('while the lists of the day are asked for, those of the day before stay', async () => {
  const picks = new Picks(app, meta)
  const real = meta.tmdb.get
  meta.cachePut('picks:movie', { at: 1, lists: { 'genre:28': [{ tmdbId: 1, kind: 'movie', title: 'x' }] } })
  meta.tmdb.get = async (path) => {
    if (path.startsWith('/discover/')) throw new Error('no more')
    return { results: [{ id: 2, title: 'y' }] }
  }
  await assert.rejects(picks.ask('movie'))
  meta.tmdb.get = real
  assert.deepEqual(Object.keys(meta.cacheGet('picks:movie').lists).sort(), ['fresh', 'genre:28', 'popular', 'trending'])
})

test('a season marked as seen goes on with the next one, and takes nobody else out of the row', () => {
  db.run("INSERT INTO users (id, name, created) VALUES ('u', 'U', 1)")
  const userdata = new UserData(app, queries)
  const show = (key, seasons, episodes) => {
    db.run("INSERT INTO series (id, source_id, name, grp) VALUES (?, 'lib:a', 'Show', 'g')", key)
    for (let s = 1; s <= seasons; s++) {
      for (let e = 1; e <= episodes; e++) {
        db.run("INSERT INTO episodes (id, series_key, season, episode, title) VALUES (?, ?, ?, ?, 'E')",
          `${key}:${s}x${e}`, key, s, e)
      }
    }
  }
  show('lib:a:s:1', 2, 10)
  show('lib:a:s:2', 1, 900)
  userdata.saveProgress('u', { itemId: 'lib:a:s:1:1x1', kind: 'episode', position: 5, duration: 100, updated: 0 }, 1000)
  const all = (key, many) => Array.from({ length: many }, (_, i) => `${key}:1x${i + 1}`)
  userdata.mark('u', 'episode', all('lib:a:s:1', 10).reverse(), true)
  db.run('UPDATE progress SET updated = updated - 5000')
  userdata.mark('u', 'episode', all('lib:a:s:2', 899), true)
  const row = userdata.continueItems('u').map((c) => `${c.series.id} ${c.episode.season}x${c.episode.episode}`)
  assert.deepEqual(row, ['lib:a:s:2 1x900', 'lib:a:s:1 2x1'])
  const progress = new Map(db.all('SELECT * FROM progress').map((r) => [r.item_id, { ...r, itemId: r.item_id }]))
  const next = carryOnWith(queries.episodes('lib:a:s:1'), progress).episode
  assert.deepEqual([next.season, next.episode], [2, 1])
  // Marked at one and the same moment, as an earlier version did
  for (const p of progress.values()) p.updated = 1
  assert.equal(carryOnWith(queries.episodes('lib:a:s:1'), progress).episode.id, 'lib:a:s:1:2x1')
  userdata.mark('u', 'episode', all('lib:a:s:1', 10), false)
  assert.equal(userdata.continueItems('u').length, 1)
})

test("a new episode's name is asked for although the season is known, and once a day", async () => {
  const id = 'lib:a:s:new-episode'
  const put = (n) => db.run('INSERT INTO episodes (id, series_key, season, episode, title) VALUES (?, ?, 1, ?, ?)', id + n, id, n, 'x')
  put(1); put(2)
  const was = meta.tmdb.get
  let asked = 0
  meta.tmdb.get = async () => { asked++; return { episodes: [1, 2].concat(asked > 1 ? 3 : []).map((n) => ({ episode_number: n, name: 'Name ' + n })) } }
  const aged = (days) => {
    const k = 'season:777:1', kept = meta.cacheGet(k)
    meta.cachePut(k, { ...kept, at: Date.now() - days * 86400_000 })
  }
  try {
    assert.equal((await meta.seasonInfo(id, 777, 1))[2].name, 'Name 2')
    aged(20)
    await meta.seasonInfo(id, 777, 1)
    assert.equal(asked, 1, 'all of them are known')
    put(3)
    assert.equal((await meta.seasonInfo(id, 777, 1))[3].name, 'Name 3')
    put(4)
    await meta.seasonInfo(id, 777, 1)
    assert.equal(asked, 2, 'TMDB may not have it yet: not again today')
  } finally { meta.tmdb.get = was }
})

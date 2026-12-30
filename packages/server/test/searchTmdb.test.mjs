// A search with TMDB's help: which of its titles a provider's name is (core/src/lib/sameTitle.ts), and what a search
// finds before and after it was asked (src/data/nameSearch.ts, searchTmdb.ts).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-find-'))
const out = join(dir, 'find.mjs')
buildSync({
  stdin: {
    contents: `export { Meta } from './data/meta'; export { Copies } from './data/copies'
      export { NameSearch } from './data/nameSearch'; export { SearchTmdb } from './data/searchTmdb'
      export { Db } from './db/sqlite'; export { toMovie, toSeries } from './db/rows'
      export { fits, named, titled } from '@broadcastr/core/lib/sameTitle'
      export { titleQueries } from '@broadcastr/core/lib/tmdb'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const {
  Meta, Copies, NameSearch, SearchTmdb, Db, toMovie, toSeries, fits, named, titled, titleQueries,
} = await import(pathToFileURL(out).href)

test('a provider’s name is a title of TMDB’s only when nothing speaks against it', () => {
  const is = (name, title, year, kind = 'movie') => fits(kind, named(name), titled(title, year)) > 0
  for (const [name, title, year] of [
    ['EN - Harry Potter 5 Harry Potter And The Order Of The Phoenix Extended (2007)', 'Harry Potter and the Order of the Phoenix', '2007'],
    ["EN - Harry Potter 1 Harry Potter And The Philosopher's Sorcerers Stone (2001)", "Harry Potter and the Philosopher's Stone", '2001'],
    ['EN - Harry Potter 7 PT2 Harry Potter And The Deathly Hallows 4K (2011)', 'Harry Potter and the Deathly Hallows: Part 2', '2011'],
    ['EN - Rocky 1 (1976) SYLVESTER STALLONE', 'Rocky', '1976'],
    ['EN - Rocky 2 (1979)', 'Rocky II', '1979'],
    ['Mission Impossible Dead Reckoning Part One (2023)', 'Mission: Impossible - Dead Reckoning Part One', '2023'],
    ['John Wick Chapter 3 Parabellum', 'John Wick: Chapter 3 - Parabellum', '2019'],
    ['EN - The Fast & Furious 8, The Fate Of The Furious (2017)', 'The Fate of the Furious', '2017'],
    ['EN - Rocky 5 (1990)', 'Rocky V', '1990'],
    ['EN - Terminator 5 Genisys 4K (2015)', 'Terminator Genisys', '2015'],
  ]) assert.ok(is(name, title, year), name)
  for (const [name, title, year] of [
    ['EN - Harry Potter 7 PT2 Harry Potter And The Deathly Hallows (2011)', 'Harry Potter and the Deathly Hallows: Part 1', '2010'],
    ['Step Up (2006)', 'Up', '2006'],
    ['Toy Story 2', 'Toy Story', '1995'],
    ['Rocky (1976)', 'Rocky II', '1979'],
    ['Dune (1984)', 'Dune', '2021'],
    ['The Making of Alien (1979)', 'Alien', '1979'],
    ['Love Me (2025)', 'Love Me Love Me', '2026'],
    ['Der Pate (1972)', 'The Godfather', '1972'],
  ]) assert.ok(!is(name, title, year), name)
  // (a show may have the year of a later season, a film not)
  assert.ok(is('The Show (2020)', 'The Show', '2015', 'series'))
  assert.ok(!is('The Show (2015)', 'The Show', '2020', 'series'))
  assert.equal(titleQueries('EN - Harry Potter 5 Harry Potter And The Order Of The Phoenix Extended (2007)').queries[1],
    'Harry Potter And The Order Of The Phoenix')
})

// ---------------------------------------------------------------- the search itself

const db = new Db(join(dir, 'test.db'))
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
let version = 1
const app = {
  db, versions: {}, events: { send () {} }, settings: { tmdbEnabled: true, tmdbKey: 'key', tmdbApi: '' }, log () {},
  changed () {}, v: () => 'v' + version, source () {},
}
const one = (table, make) => (id) => {
  const r = db.get(`SELECT * FROM ${table} WHERE id = ?`, id)
  return r && make(r)
}
const catalog = { enabledIds: () => ['p', 'lib:a'] }
const queries = {
  movie: one('movies', toMovie), series: one('series', toSeries), catalog, kidsOk: () => true,
  guides: { withGuide: (x) => x }, versions: { offerArchive: (x) => x },
  parental: { markChannels: (x) => x, markVod: (_, x) => x, levels () {} },
}
queries.copies = new Copies(app, catalog, (kind, id) => (kind === 'movie' ? queries.movie(id) : queries.series(id)))
const meta = new Meta(app, queries)
const names = new NameSearch(app, queries, { hidden: new Set(), hiddenGroups: new Set() })
names.tmdb = { search: new SearchTmdb(meta), meta }
const viewer = { id: 'u', kids: false, prefs: { combineVariants: true, qualityPref: 'best', lang: 'en' } }

const HP = [
  [671, "Harry Potter and the Philosopher's Stone", 2001], [672, 'Harry Potter and the Chamber of Secrets', 2002],
  [674, 'Harry Potter and the Goblet of Fire', 2005], [675, 'Harry Potter and the Order of the Phoenix', 2007],
].map(([id, title, y]) => ({ id, title, release_date: y + '-07-01', poster_path: `/${id}.jpg`, overview: 'long' }))
const asked = []
let down = false
meta.tmdb.get = async (path, params = {}) => {
  asked.push(path)
  if (down) throw new Error('TMDB HTTP 503')
  if (path === '/search/movie') return { results: params.query === 'harry potter' ? [HP[2], HP[0]] : [] }
  if (path === '/search/collection') return { results: [{ id: 1241, name: 'Harry Potter Collection' }] }
  if (path === '/collection/1241') return { parts: [...HP].reverse() }
  return { results: [] }
}
const add = (id, name, source = 'p') =>
  db.run("INSERT INTO movies (id, source_id, name, grp, poster) VALUES (?, ?, ?, 'g', 'http://p/x.jpg')", id, source, name)
add('5', 'EN - Harry Potter 5 Harry Potter And The Order Of The Phoenix Extended (2007)')
add('4', 'EN - Harry Potter 4 Harry Potter And The Goblet Of Fire 4K (2005)')
add('d', 'EN - Harry Potter 20th Anniversary Return To Hogwarts (2022)')
add('2', 'Harry Potter And The Chamber Of Secrets')
add('4b', 'EN - Harry Potter 4 Harry Potter And The Goblet Of Fire Extended (2005)')
add('1', "EN - Harry Potter 1 Harry Potter And The Philosopher's Sorcerers Stone Extended (2001)")
add('z', 'EN - Zebra (2001)')

test('the first answer waits for nobody, in the order the films came out as far as that is known', () => {
  const r = names.search(viewer, 'harry potter')
  assert.equal(asked.length, 0)
  assert.equal(r.more, true)
  assert.deepEqual(r.movies.map((m) => m.id[0]), ['1', '4', '5', 'd', '2'])
  assert.equal(names.search(viewer, 'ha').more, undefined)
})

test('TMDB’s names, posters and order, asked for once and remembered', async () => {
  const [r] = await Promise.all([names.better(viewer, 'harry potter'), names.better(viewer, 'Harry  Potter')])
  assert.deepEqual(r.movies.map((m) => m.title), [HP[0].title, HP[1].title, HP[2].title, HP[3].title, undefined])
  assert.match(r.movies[0].poster, /\/t\/p\/.*671\.jpg/)
  assert.equal(r.movies[1].year, '2002')
  // (the copies of one film are one card, whatever they were called; the provider's own name stays)
  assert.equal(r.movies[2].versions.length, 2)
  assert.match(r.movies[2].name, /^EN - Harry Potter 4/)
  assert.equal(r.movies[4].id, 'd')
  assert.equal(r.more, undefined)
  assert.deepEqual([...asked].sort(), ['/collection/1241', '/search/collection', '/search/movie', '/search/tv'])
  // From now on it is there at once, for any search, and nobody is asked
  const again = names.search(viewer, 'harry potter')
  assert.deepEqual(again.movies.map((m) => m.title), r.movies.map((m) => m.title))
  assert.equal(names.search(viewer, 'goblet').movies[0].title, HP[2].title)
  assert.equal(asked.length, 4)
})

test('a film series that isn’t found by the words is found by its first film', async () => {
  const real = meta.tmdb.get
  meta.tmdb.get = async (path) => ({
    '/search/movie': { results: [{ id: 1, title: 'The Fast and the Furious', release_date: '2001-01-01' }] },
    '/search/collection': { results: [{ id: 3, name: 'Something Else Collection' }] },
    '/movie/1': { belongs_to_collection: { id: 9, name: 'The Fast and the Furious Collection' } },
    '/collection/9': { parts: [{ id: 2, title: 'Fast Five', release_date: '2011-01-01' }, { id: 1, title: 'The Fast and the Furious', release_date: '2001-01-01' }] },
  })[path] ?? { results: [] }
  const a = await names.tmdb.search.ask('fast and furious')
  meta.tmdb.get = real
  assert.deepEqual(a.sets, [{ name: 'the fast and the furious', films: [{ id: 1, year: '2001' }, { id: 2, year: '2011' }] }])
  assert.deepEqual(a.movies.map((m) => m.id), [1, 2])
})

test('after a new import the answer that was kept is compared with the new titles', async () => {
  add('5b', 'EN - Harry Potter 5 Harry Potter And The Order Of The Phoenix 4K (2007)')
  version++
  assert.equal(names.search(viewer, 'harry potter').more, true)
  const r = await names.better(viewer, 'harry potter')
  assert.equal(r.movies[3].versions.length, 2)
  assert.equal(asked.length, 4)
})

test('what somebody chose stays, and so does what is there when TMDB is out of reach', async () => {
  db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', 'z', JSON.stringify({ id: 'z', manual: 'none' }))
  assert.equal(meta.learn('z', { tmdbId: 9, title: 'Zebra' }), undefined)
  down = true
  await assert.rejects(names.better(viewer, 'zebra'))
  assert.equal(names.search(viewer, 'zebra').movies[0].id, 'z')
  // (your own have their names from elsewhere: nobody is asked)
  add('own', 'Giraffe (2001)', 'lib:a')
  version++
  assert.equal(names.search(viewer, 'giraffe').more, undefined)
  app.settings.tmdbEnabled = false
  assert.equal(names.search(viewer, 'zebra').more, undefined)
})

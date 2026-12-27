// A file with several episodes in it ("S01E02-E03"): how it is read, kept and called, and that the second of them is
// neither missing nor news (core lib/episodeNumbers.ts, src/db/rows.ts, src/data/newEpisodes.ts).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-double-'))
const out = join(dir, 'double.mjs')
buildSync({
  stdin: {
    contents: `export * from '@broadcastr/core/lib/episodeNumbers'
      export { carryOnWith } from '@broadcastr/core/lib/episodes'
      export { parseEpisodeTitle } from '@broadcastr/core/lib/util'
      export { NewEpisodes } from './data/newEpisodes'
      export { jellyfin } from './library/jellyfin'
      export { episodeParams, toEpisode, EPISODE_COLS } from './db/rows'
      export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const {
  numberOf, episodeLabel, numbersIn, lastEpisode, carryOnWith, parseEpisodeTitle, NewEpisodes, jellyfin,
  episodeParams, toEpisode, EPISODE_COLS, Db,
} = await import(pathToFileURL(out).href)
const db = new Db(join(dir, 'test.db'))
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('which episodes are in a file, and what it is called', () => {
  assert.deepEqual([undefined, '', 'E03', '-E03E04', '-S01E03', '-03', 'E26'].map((x) => lastEpisode(2, x)),
    [undefined, undefined, 3, 4, 3, 3, 26])
  assert.deepEqual(['-100', 'E02', 'E01', '-03-02', 'E900'].map((x) => lastEpisode(2, x)), Array(5).fill(undefined))
  const two = { season: 1, episode: 2, last: 3 }
  assert.deepEqual([numberOf(two), episodeLabel(two), numbersIn(two)], ['2-3', 'S1E2-3', [2, 3]])
  assert.deepEqual([numberOf({ episode: 4 }), numbersIn({ episode: 4 })], ['4', [4]])
})

test('a playlist that writes them so has an episode there, and not a show of that name', () => {
  const read = (t) => { const e = parseEpisodeTitle(t); return e && [e.show, e.season, e.episode, e.last, e.rest] }
  assert.deepEqual(read('Show S01E02E03 Two Parter'), ['Show', 1, 2, 3, 'Two Parter'])
  assert.deepEqual(read('Show S01 E02-E03'), ['Show', 1, 2, 3, ''])
  assert.deepEqual(read('Show S01E02'), ['Show', 1, 2, undefined, ''])
  assert.deepEqual(read('Show S01E02 - Eleven'), ['Show', 1, 2, undefined, 'Eleven'])
  assert.deepEqual(read('Show 1x02 Title'), ['Show', 1, 2, undefined, 'Title'])
})

const episode = (n, last) => ({ id: `s:e${n}`, seriesKey: 's', season: 1, episode: n, ...(last ? { last } : {}), title: 'T' + n })
const put = (e) => db.run(
  `INSERT OR REPLACE INTO episodes (${EPISODE_COLS}) VALUES (${EPISODE_COLS.split(',').map(() => '?').join()})`,
  ...episodeParams(e)
)

test('kept with it, and after it comes the one behind both', () => {
  put(episode(2, 3))
  assert.deepEqual(toEpisode(db.get("SELECT * FROM episodes WHERE id = 's:e2'")), episode(2, 3))
  const seen = new Map([['s:e2', { itemId: 's:e2', position: 100, duration: 100, updated: 1 }]])
  assert.equal(carryOnWith([episode(1), episode(2, 3), episode(4)], seen).episode.episode, 4)
})

test('a new file with two is one piece of news, and one that turns out to have had two is none', () => {
  db.run("INSERT INTO users (id, name, created) VALUES ('ada', 'Ada', 1)")
  db.run("INSERT INTO favorites (user_id, item_id, kind, added) VALUES ('ada', 's', 'series', 1)")
  const told = []
  const app = {
    db, log () {}, phone: { tell: (n) => told.push(n.text) }, auth: { users: () => [{ id: 'ada' }] },
  }
  let episodes = [episode(1), episode(2)]
  const queries = {
    series: () => ({ id: 's', name: 'Show' }), episodes: () => episodes, parental: { pinSet: false }, kidsOk: () => true,
  }
  const news = new NewEpisodes(app, queries, { changed () {}, viewer: (u) => u })
  after(() => news.close())
  const known = () => JSON.parse(db.get("SELECT data FROM followed WHERE id = 's'").data).known
  news.note('s')
  // (the same file, its name read better)
  episodes = [episode(1), episode(2, 3)]
  news.note('s')
  assert.deepEqual([told, known()], [[], ['1x1', '1x2', '1x3']])
  episodes.push(episode(4, 5))
  news.note('s')
  assert.equal(told.length, 1)
  assert.match(told[0], /^New episode: S1E4-5/)
  assert.deepEqual(news.newFor('ada').get('s'), [{ season: 1, episode: 4, last: 5 }])
  // The second of them by itself later on is nothing new either
  episodes.push(episode(5))
  news.note('s')
  assert.equal(told.length, 1)
})

test('Jellyfin says itself which is the last in a file', async (t) => {
  const web = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ Items: [
      { Id: 'a', Name: 'Both', SeriesId: 's', ParentIndexNumber: 1, IndexNumber: 2, IndexNumberEnd: 3 },
      { Id: 'b', Name: 'One', SeriesId: 's', ParentIndexNumber: 1, IndexNumber: 4 },
    ] }))
  })
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve))
  t.after(() => web.close())
  const c = jellyfin({ type: 'jellyfin', url: `http://127.0.0.1:${web.address().port}`, token: 'x', userId: 'u' }, 'x')
  assert.deepEqual((await c.episodes({ key: 'k' }, 0)).map((e) => [e.episode, e.last]), [[2, 3], [4, undefined]])
})

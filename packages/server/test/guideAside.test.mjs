// What goes through the whole guide after it was read, and lets the streams have their turn meanwhile: the kinds TMDB
// is asked about (src/data/kinds.ts), and what is to come under a series rule's title (src/data/guideWords.ts).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-aside-'))
const out = join(dir, 'aside.mjs')
buildSync({
  stdin: {
    contents: `export { Kinds } from './data/kinds'
      export { programmesCalled, programmesWith } from './data/guideWords'
      export { Catalog } from './data/catalog'
      export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { Kinds, Catalog, Db, programmesCalled, programmesWith } = await import(pathToFileURL(out).href)
const HOUR = 3600_000, now = Date.now()
const opened = []
function guide (name, rows) {
  const db = new Db(join(dir, name + '.db'))
  opened.push(db)
  const put = db.raw.prepare('INSERT INTO programmes (id, epg_key, start, stop, title, genre) VALUES (?, ?, ?, ?, ?, ?)')
  db.tx(() => {
    for (const [id, title, at = 1, key = 'g|a', genre = null] of rows) {
      put.run(id, key, now + at * HOUR, now + (at + 1) * HOUR, title, genre)
    }
  })
  return db
}
after(() => { for (const db of opened) db.close(); rmSync(dir, { recursive: true, force: true }) })

test('a big guide is gone through a little at a time, wherever its programmes are', async () => {
  const rows = Array.from({ length: 30_000 }, (_, i) => [i + 1, i % 2 ? 'Family Quiz' : 'Quiet Hour'])
  // (what an import adds comes after what was there, also a long way after)
  rows.push([5_000_000_000, 'Family Quiz'], [5_000_000_001, 'Family Quiz', 1, 'g|a', 'news'])
  rows.push([5_000_000_002, 'Family Quiz', 24 * 9])
  const db = guide('kinds', rows)
  let changed = 0, turns = 0, going = true
  const app = { db, log () {}, changed () { changed++ } }
  const kinds = new Kinds(app, {
    on: true,
    cacheGet: (key) => ({ at: now, kind: key === 'kind:family quiz' ? 'series' : null }),
    cachePut () {},
    tmdb: () => assert.fail('everything in it was asked about before'),
  })
  const count = () => { turns++; if (going) setImmediate(count) }
  setImmediate(count)
  await kinds.look()
  going = false
  // (30,000 of them are six lots to read, and 15,000 thirty to write)
  assert.ok(turns >= 30, `everything else had its turn ${turns} times`)
  const of = (kind) => db.get('SELECT COUNT(*) AS n FROM programmes WHERE genre = ?', kind).n
  assert.deepEqual([of('series'), of('news'), changed], [15_001, 1, 1])
})

test('what is to come under a title: that title only, on one channel or all, the soonest first', () => {
  const db = guide('called', [
    [1, 'The Show', 5], [2, 'New: The Show', 2, 'g|b'], [3, 'The Show Must Go On', 1], [4, 'the show', 3],
    [5, 'The Show', -3], [6, 'Новости', 1], ...Array.from({ length: 3000 }, (_, i) => [100 + i, 'Show and Tell', 1]),
  ])
  const ids = (...asked) => programmesCalled(db, asked, now).map((l) => l.map((p) => p.id))
  assert.deepEqual(
    ids({ title: 'The Show' }, { title: 'The Show', key: 'g|a' }, { title: 'The Show', key: '' }, { title: 'новости' }),
    [[2, 4, 1], [4, 1], [], [6]]
  )
  assert.deepEqual(ids({ title: '...' }), [[]])
  assert.deepEqual(programmesWith(db, 'the show', now, 2).map((p) => p.id), [3, 2])
})

test('questions one after the other are answered by one thread, and one given up ends with its own', async (t) => {
  buildSync({
    entryPoints: [join(src, 'import/worker.ts')],
    bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'worker.mjs'), logLevel: 'silent',
  })
  guide('thread', [[1, 'The Show', 1], [2, 'News', 2]])
  // (all of a catalog that a question needs)
  const catalog = Object.assign(Object.create(Catalog.prototype), {
    app: { paths: { db: join(dir, 'thread.db') }, settings: { userAgent: 'x' } },
    workerFile: join(dir, 'worker.mjs'), looking: new Set(), closed: false,
  })
  t.after(async () => { for (const w of catalog.looking) await w.terminate() })
  const ask = (said, signal = new AbortController().signal) =>
    catalog.aside({ job: 'search', said, after: now, limit: 10 }, signal)
  const ids = (list) => list.map((p) => p.id)
  assert.deepEqual(ids(await ask('show')), [1])
  const [thread] = catalog.looking
  assert.deepEqual(ids(await ask('news')), [2])
  for (let i = 0; i < 12; i++) await ask('news')
  assert.deepEqual([...catalog.looking], [thread], 'the same one, kept for the next')
  assert.ok(thread.listenerCount('exit') + thread.listenerCount('error') < 5, 'and nothing piles up on it')
  // Two at once are two, of which one is kept
  assert.deepEqual((await Promise.all([ask('show'), ask('news')])).map(ids), [[1], [2]])
  assert.equal(catalog.looking.size, 1)
  const typing = new AbortController()
  const first = ask('show', typing.signal)
  typing.abort()
  await assert.rejects(first, /Stopped/)
  assert.equal(catalog.looking.size, 0, 'what nobody waits for does not go on')
  assert.deepEqual(ids(await ask('show')), [1])
})

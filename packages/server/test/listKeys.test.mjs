// What a list is kept under (src/data/queries.ts): profiles with the same settings share one, and nobody may get
// one that was made for somebody else, least of all a kids profile. Also the searches of the guide, which are made
// in a thread of their own and must leave out the same (guideWords.ts), and what the guide's questions cost.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bcr-keys-'))
const js = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
buildSync({
  stdin: {
    contents: `export { Db } from './db/sqlite'
      export { Queries } from './data/queries'
      export { Joins } from './data/joins'
      export { Lineup } from './data/lineup'
      export { Parental } from './data/parental'
      export { Catalog } from './data/catalog'
      export { Sports } from './data/sports'
      export { Backups } from './backup/backups'
      export { DEFAULT_PREFS } from '@broadcastr/core/prefs'`,
    resolveDir: src,
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lib.mjs'), banner: { js }, logLevel: 'silent',
})
buildSync({
  entryPoints: [join(src, 'import/worker.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'worker.mjs'), banner: { js }, logLevel: 'silent',
})
const {
  Db, Queries, Joins, Lineup, Parental, Catalog, Sports, Backups, DEFAULT_PREFS,
} = await import(pathToFileURL(join(dir, 'lib.mjs')).href)

const HOUR = 3600_000
let db, app, catalog, q, lineup, parental
before(() => {
  const file = join(dir, 'lists.db')
  db = new Db(file)
  app = {
    db, versions: {}, settings: { userAgent: 'test' }, paths: { db: file, data: dir },
    v (...tables) { return tables.map((t) => this.versions[t] || 0).join('.') },
    changed (tables) { for (const t of tables) this.versions[t] = (this.versions[t] || 0) + 1 },
    sources: () => [{ id: 'p', name: 'P', type: 'xtream', enabled: true, lastSync: Date.now() }], source: () => undefined,
    reads () {}, importsChanged () {}, tries: { beginPin: () => () => undefined }, onSettings () {}, log () {},
  }
  catalog = new Catalog(app, join(dir, 'worker.mjs'))
  const joins = new Joins(app)
  lineup = new Lineup(app)
  q = new Queries(app, catalog, joins, lineup)
  parental = q.parental = new Parental(app, joins)
  const groups = { News: ['News One HD', 'News One SD', 'News Two'], 'XXX Adult': ['Late One', 'Late Two'], Films: ['Films'] }
  let n = 0
  for (const [i, [grp, names]] of Object.entries(groups).entries()) {
    db.run('INSERT INTO groups VALUES (?, ?, ?, ?, ?, ?)', `p:live:${grp}`, 'p', 'live', grp, names.length, i)
    for (const name of names) {
      db.run('INSERT INTO channels (id, source_id, name, grp, num) VALUES (?, ?, ?, ?, ?)', 'c' + ++n, 'p', name, grp, n)
      db.run('INSERT INTO movies (id, source_id, name, grp) VALUES (?, ?, ?, ?)', 'm' + n, 'p', name + ' film', grp)
      const key = 'g|' + name.toLowerCase()
      if (name === 'Films') continue
      db.run('INSERT INTO epg_channels VALUES (?, ?, ?, ?)', key, 'g', '[]', name)
      db.run('INSERT INTO epg_pins VALUES (?, ?)', 'c' + n, key)
      for (const [k, title] of ['Hockey tonight', 'Le café – ニュース', 'The end'].entries()) {
        db.run('INSERT INTO programmes (epg_key, start, stop, title, descr, genre) VALUES (?, ?, ?, ?, ?, ?)', key,
          Date.now() + (k - 0.5) * HOUR, Date.now() + (k + 0.5) * HOUR, title, `On ${name}`, k ? null : 'sports')
      }
    }
  }
  db.run("INSERT INTO epg_sources VALUES ('g', ?, 0)", JSON.stringify({ id: 'g', name: 'G', enabled: true, lastSync: Date.now() }))
})
after(() => { catalog.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })

const who = (id, prefs = {}, more = {}) => ({ id, prefs: { ...DEFAULT_PREFS, combineVariants: false, ...prefs }, ...more })
const everything = who('grown-up')
/** Everybody who may get another list than the next one */
const all = [
  everything, who('kid', {}, { kids: true }), who('shy', { hideAdult: true }), who('merged', { combineVariants: true }),
  who('low', { combineVariants: true, qualityPref: 'low' }), who('guided', { hideNoGuide: true }),
  who('curious', { showHidden: true }), who('strict kid', {}, { kids: true, maxRating: 1, allowUnrated: false }),
  who('kid who hides', { hideAdult: true, showHidden: true }, { kids: true }),
]
const names = (list) => list.map((c) => c.name).join(', ')

test('each gets the list made for them, whoever asked before', async () => {
  lineup.setChannels(['c3'], { hidden: true })
  const groups = ['all', 'of:p', 'p:live:News', 'p:live:XXX Adult']
  const right = new Map()
  for (const v of all) {
    for (const g of groups) {
      // (nothing is kept from anybody else: as if they were the only one)
      app.changed(['channels', 'movies'])
      right.set(v.id + g, names(await q.channelsFor(v, g)))
      right.set(v.id + g + 'films', names(await q.vodFor(v, 'movie', g.replace('live', 'movie'))))
    }
  }
  assert.match(right.get('grown-upall'), /Late One/)
  assert.match(right.get('curiousall'), /News Two/)
  for (const v of all) {
    if (v.kids || v.prefs.hideAdult) assert.doesNotMatch(right.get(v.id + 'all') + right.get(v.id + 'allfilms'), /Late/)
    if (v.kids) assert.equal(right.get(v.id + 'p:live:XXX Adult'), '')
  }
  assert.equal(right.get('strict kidallfilms'), '')
  assert.ok(new Set(all.map((v) => right.get(v.id + 'all'))).size >= 5)
  for (const order of [all, [...all].reverse()]) {
    app.changed(['channels', 'movies'])
    for (const v of order) {
      for (const g of groups) {
        assert.equal(names(await q.channelsFor(v, g)), right.get(v.id + g), `${v.id}: ${g}`)
        const films = names(await q.vodFor(v, 'movie', g.replace('live', 'movie')))
        assert.equal(films, right.get(v.id + g + 'films'), `${v.id}: films, ${g}`)
      }
    }
  }
  lineup.setChannels(['c3'], { hidden: false })
})

test('two share a list only when it is the same for both', async () => {
  const twin = who('twin')
  assert.equal(q.channelsKey(everything, 'all'), q.channelsKey(twin, 'all'))
  const keys = all.map((v) => q.channelsKey(v, 'all'))
  // (the strict kid's limit is for films: its channels are the other kid's)
  assert.equal(new Set(keys).size, all.length - 1)
  assert.equal(new Set(all.map((v) => q.vodKey(v, 'movie', 'all'))).size, all.length - 2)
  // What is somebody's own is never kept for others
  for (const own of ['fav', 'recent', 'usual', 'my:1']) assert.equal(q.channelsKey(everything, own), undefined, own)
  for (const own of ['fav', 'new', 'picks', 'my:1']) assert.equal(q.vodKey(everything, 'movie', own), undefined, own)
  // A group's name with all sorts in it is a name, and no way to another's list
  const kid = all[1]
  const [, , sort, ...rest] = JSON.parse(q.channelsKey(everything, 'all'))
  for (const forged of [`all","${sort}`, 'all|provider|' + rest.join('|'), JSON.stringify(['all', sort, ...rest])]) {
    assert.ok(!keys.includes(q.channelsKey(kid, forged)))
    assert.equal(names(await q.channelsFor(kid, forged)), '')
  }
})

test('a lock shows for everybody at once, and is no part of the list that is kept', async () => {
  await parental.setPin('1234', undefined, 'x')
  const first = await q.channelsFor(everything, 'p:live:News')
  assert.ok(first.every((c) => !c.locked))
  const before = parental.marksKey
  parental.setLock('channel', 'c1', true)
  assert.notEqual(parental.marksKey, before)
  for (const v of [everything, who('twin')]) {
    const list = await q.channelsFor(v, 'p:live:News')
    assert.deepEqual(list.filter((c) => c.locked).map((c) => c.id), ['c1', 'c2'])
  }
  parental.setLock('channel', 'c1', false)
  assert.ok((await q.channelsFor(who('twin'), 'p:live:News')).every((c) => !c.locked))
  await parental.setPin(null, '1234', 'x')
})

test('all channels follow the order of the groups at once', async () => {
  assert.match(names(await q.channelsFor(everything, 'all')), /^News One HD/)
  lineup.setOrder('groups:live', ['p:live:Films', 'p:live:News'])
  assert.match(names(await q.channelsFor(everything, 'all')), /^Films, News One HD/)
  lineup.setOrder('groups:live', [])
  assert.match(names(await q.channelsFor(everything, 'all')), /^News One HD/)
})

test('what is on TV is found for each as their lists are, and only the last search counts', async () => {
  const on = async (v, said) => [...new Set((await q.programmes.search(v, said)).flatMap((h) => h.channels)
    .map((c) => c.name))].sort().join(', ')
  const grown = 'Late One, Late Two, News One HD, News One SD, News Two'
  for (const said of ['hockey', 'café', 'ニュース', 'the end']) {
    assert.equal(await on(everything, said), grown, said)
    assert.equal(await on(all[1], said), 'News One HD, News One SD, News Two', said)
    assert.equal(await on(all[2], said), 'News One HD, News One SD, News Two', said)
    assert.equal(await on(everything, said), grown, said)
  }
  assert.deepEqual(await q.programmes.search(everything, 'nothing like it'), [])
  for (const v of [all[1], all[2]]) {
    const channels = [...q.channelsByEpgKeyCached(v).values()].flat().concat(q.sportyWithoutGuide(v))
    assert.ok(channels.length && channels.every((c) => c.group !== 'XXX Adult'))
  }
  assert.ok([...q.channelsByEpgKeyCached(everything).values()].flat().some((c) => c.group === 'XXX Adult'))
  // Typing on: the ones before are given up, somebody else's isn't
  const typed = ['hoc', 'hock', 'hockey'].map((said) => q.programmes.search(everything, said, 50, 'tv'))
  const other = q.programmes.search(everything, 'hockey', 50, 'phone')
  const went = await Promise.allSettled([...typed, other])
  assert.deepEqual(went.map((r) => r.status), ['rejected', 'rejected', 'fulfilled', 'fulfilled'])
  assert.deepEqual(went.slice(0, 2).map((r) => r.reason.status), [409, 409])
  // The page is gone
  const gone = new AbortController()
  const left = q.programmes.search(everything, 'hockey', 50, 'tv', gone.signal)
  gone.abort()
  await assert.rejects(left)
  assert.ok((await q.programmes.search(everything, 'hockey', 50, 'tv')).length)
})

test('why a guide could not be read is told to admins only', async () => {
  const told = []
  app.toast = (text, kind, userId) => told.push([userId, text])
  app.auth = { users: () => [{ id: 'boss', role: 'admin' }, { id: 'guest', role: 'user' }] }
  await catalog.importEpg('g')
  assert.deepEqual(told, [['boss', 'G: This guide has no URL or file.']])
})

test('what every page with the guide asks is read from an index alone', () => {
  const now = Date.now()
  const plan = db.all('EXPLAIN QUERY PLAN SELECT DISTINCT epg_key, genre FROM programmes '
    + 'WHERE start <= ? AND stop > ? AND genre IS NOT NULL', now, now).map((r) => r.detail).join('; ')
  assert.match(plan, /COVERING INDEX programmes_kinds/)
})

test('a slow read lets others write, and ends with the database', async () => {
  db.exec('CREATE TABLE many (n INTEGER); INSERT INTO many '
    + 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 400000) SELECT n FROM c')
  const other = new Db(join(dir, 'lists.db'), { migrate: false })
  let seen = 0, turns = 0
  const timer = setInterval(() => {
    turns++
    // (an import writes, and then the server: on the connection that reads, that was refused from here on)
    other.kvSet('import', turns)
    db.kvSet('server', turns)
  }, 1)
  await db.slowly('SELECT n FROM many WHERE n > ?', [0], () => { seen++ })
  clearInterval(timer)
  assert.equal(seen, 400_000)
  assert.ok(turns > 3, `${turns} turns`)
  await assert.rejects(db.slowly('SELECT n FROM many', [], () => { throw new Error('no more') }), /no more/)
  assert.equal(db.kvGet('server'), turns)
  other.close()
  // The scan of the Sports page is one of those: for everybody who asks at once, once
  const sports = new Sports(app, q)
  const [one, two] = await Promise.all([sports.sportyProgrammes(Date.now()), sports.sportyProgrammes(Date.now())])
  assert.equal(one, two)
  assert.equal(one.filter((p) => p.title === 'Hockey tonight').length, 5)
})

test('while a guide is read in, the games go by the one from before', async () => {
  const sports = new Sports(app, q)
  let reading = true
  sports.readingGuide = () => reading
  const first = sports.sportyProgrammes(Date.now())
  app.changed(['programmes'])
  assert.equal(sports.sportyProgrammes(Date.now()), first, 'not gone through again with every few hundred programmes')
  await first
  reading = false
  assert.notEqual(sports.sportyProgrammes(Date.now()), first, 'and once it is there, by the new one')
})

test('a long list by name is in the order of its names', async () => {
  const add = db.raw.prepare('INSERT INTO series (id, source_id, name, grp) VALUES (?, ?, ?, ?)')
  const names = Array.from({ length: 3456 }, (_, i) => `Show ${(i * 7919) % 3456} ${i % 3 ? 'é' : 'E'}`)
  db.tx(() => { names.forEach((name, i) => add.run('s' + i, 'p', name, 'Shows')) })
  app.changed(['series'])
  const ada = who('ada')
  const got = (await q.vodFor(ada, 'series', 'all', 'name')).map((x) => x.name)
  const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  assert.deepEqual(got, [...names].sort(compare))
  assert.equal((await q.vodFor(ada, 'series', 'all')).length, names.length)
})

test('a small database is written out anew when much of it is empty, a big one is not', () => {
  const run = (used, free) => {
    const done = []
    const pages = { 'PRAGMA page_count': used + free, 'PRAGMA freelist_count': free, 'PRAGMA page_size': 4096 }
    const db = { get: (sql) => ({ n: pages[sql] }), exec: (sql) => done.push(sql) }
    const it = Object.assign(Object.create(Backups.prototype), { app: { db, log () {} }, quiet: () => true, compactDue: true })
    it.compact()
    it.compact()
    return done
  }
  assert.deepEqual(run(20_000, 9_000), ['VACUUM'])
  assert.deepEqual(run(20_000, 1_000), [])
  assert.deepEqual(run(250_000, 150_000), [], 'a gigabyte: everything would stand still for a minute')
})

// The numbers beside the groups (src/data/counts.ts, groupCounts.ts): as many as the list of that group has lines,
// for whoever asks, whatever is merged, hidden, matched or kept from kids.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bcr-counts-'))
const js = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
const bundle = (options, name) => buildSync({
  ...options, bundle: true, format: 'esm', platform: 'node', outfile: join(dir, name), banner: { js }, logLevel: 'silent',
})
bundle({
  stdin: {
    contents: `export { Db } from './db/sqlite'
      export { Queries } from './data/queries'
      export { Joins } from './data/joins'
      export { Lineup } from './data/lineup'
      export { Parental } from './data/parental'
      export { Catalog } from './data/catalog'
      export { Titles } from './data/counts'
      export { mergeVod, vodKey } from '@broadcastr/core/lib/vodVersions'
      export { DEFAULT_PREFS } from '@broadcastr/core/prefs'`,
    resolveDir: src,
  },
}, 'lib.mjs')
bundle({ entryPoints: [join(src, 'import/worker.ts')] }, 'worker.mjs')
const {
  Db, Queries, Joins, Lineup, Parental, Catalog, Titles, mergeVod, vodKey, DEFAULT_PREFS,
} = await import(pathToFileURL(join(dir, 'lib.mjs')).href)

const sources = ['p', 'q'].map((id) => ({ id, name: id, type: 'xtream', enabled: true, lastSync: Date.now() }))
let db, app, catalog, q
before(() => {
  const file = join(dir, 'counts.db')
  db = new Db(file)
  app = {
    db, versions: {}, settings: { userAgent: 'test' }, paths: { db: file, data: dir },
    v (...tables) { return tables.map((t) => this.versions[t] || 0).join('.') },
    changed (tables) { for (const t of tables) this.versions[t] = (this.versions[t] || 0) + 1 },
    sources: () => sources, source: (id) => sources.find((s) => s.id === id),
    reads () {}, importsChanged () {}, tries: { beginPin: () => () => undefined }, onSettings () {}, log () {},
  }
  catalog = new Catalog(app, join(dir, 'worker.mjs'))
  const joins = new Joins(app)
  q = new Queries(app, catalog, joins, new Lineup(app))
  q.parental = new Parental(app, joins)
  const channels = {
    'p|News': ['News One HD', 'News One SD', 'News Two'],
    'p|XXX Adult': ['Late One', 'Late Two'],
    'p|More': ['News One FHD', 'Elsewhere'],
    'q|News': ['First News', 'First News HD', 'Third News'],
  }
  const movies = {
    'p|Films': ['Heat (1995)', 'Heat (1995) 4K', 'EN - Heat (2013)', 'Le Chat', 'The Cat (2001)'],
    'p|XXX Adult': ['Late Film'],
    'p|New': ['Heat (1995) HD', 'Alone (2020)', 'Alone (2020) FHD'],
    'q|Films': ['Heat (1995)', 'Something (1999)'],
  }
  for (const [kind, table, of] of [['live', 'channels', channels], ['movie', 'movies', movies]]) {
    let n = 0
    for (const [i, [key, names]] of Object.entries(of).entries()) {
      const [source, grp] = key.split('|')
      db.run('INSERT INTO groups VALUES (?, ?, ?, ?, ?, ?)', `${source}:${kind}:${grp}`, source, kind, grp, names.length, i)
      for (const name of names) {
        db.run(`INSERT INTO ${table} (id, source_id, name, grp) VALUES (?, ?, ?, ?)`, kind[0] + ++n, source, name, grp)
      }
    }
  }
  // Guides for News Two, and for a channel that is merged by hand with one that has none
  for (const [id, key] of [['l3', 'g|two'], ['l8', 'g|first']]) {
    db.run('INSERT INTO epg_channels VALUES (?, ?, ?, ?)', key, 'g', '[]', key)
    db.run('INSERT INTO epg_pins VALUES (?, ?)', id, key)
  }
  db.run("INSERT INTO epg_sources VALUES ('g', ?, 0)", JSON.stringify({ id: 'g', name: 'G', enabled: true, lastSync: Date.now() }))
  for (const id of ['l7', 'l10']) db.run('INSERT INTO chan_joins (channel_id, key) VALUES (?, ?)', id, 'by-hand')
  // TMDB: "Le Chat" is "The Cat", and one copy of "Alone" is another film. Ratings for the kids.
  const art = (id, data) => db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', id, JSON.stringify({ id, ...data }))
  art('m4', { tmdbId: 7 }); art('m5', { tmdbId: 7, cert: 'PG' }); art('m9', { tmdbId: 9, alone: true })
  db.run("INSERT INTO users (id, name, role, color, created) VALUES ('grown-up', 'G', 'admin', '#fff', 1)")
  db.run("INSERT INTO favorites (user_id, item_id, kind, added) VALUES ('grown-up', 'l1', 'live', 1), ('grown-up', 'l2', 'live', 2)")
  db.run("INSERT INTO favorites (user_id, item_id, kind, added) VALUES ('grown-up', 'm1', 'movie', 1), ('grown-up', 'm2', 'movie', 2)")
  db.run("INSERT INTO guide_groups (id, kind, name, sort) VALUES ('w', 'live', 'Weekend', 0)")
  for (const id of ['l1', 'l2', 'l3']) db.run("INSERT INTO guide_group_items (group_id, item_id, added) VALUES ('w', ?, 1)", id)
})
after(() => { catalog.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })

const who = (id, prefs = {}, more = {}) => ({ id, prefs: { ...DEFAULT_PREFS, ...prefs }, ...more })
const viewers = [
  who('grown-up'), who('apart', { combineVariants: false }), who('guided', { hideNoGuide: true }),
  who('guided-apart', { hideNoGuide: true, combineVariants: false }), who('shy', { hideAdult: true }),
  who('kid', {}, { kids: true }), who('small', {}, { kids: true, maxRating: 2, allowUnrated: false }),
]
const agree = async (what) => {
  for (const [i, viewer] of viewers.entries()) {
    for (const kind of ['live', 'movie']) {
      // (counted a little at a time, as a page has it done, or at once)
      if (i % 2) await q.counts.first(viewer, kind)
      for (const g of q.groupsFor(viewer, kind)) {
        if (g.heading || g.count === undefined) continue
        const list = kind === 'live' ? await q.channelsFor(viewer, g.key) : await q.vodFor(viewer, kind, g.key)
        assert.equal(g.count, list.length, `${what}: ${viewer.id}, ${kind}, ${g.key}`)
      }
    }
  }
}
const count = (viewer, kind, key) => q.groupsFor(viewer, kind).find((g) => g.key === key)?.count

test('a group says how many lines its list has, for everybody', async () => {
  await agree('at first')
  assert.equal(count(viewers[0], 'live', 'p:live:News'), 2, 'HD and SD are one line')
  assert.equal(count(viewers[0], 'live', 'fav'), 1)
  assert.equal(count(viewers[1], 'live', 'p:live:News'), 3, 'unless they are listed apart')
  assert.equal(count(viewers[6], 'movie', 'p:movie:Films'), 1, 'one of them is rated for this profile')
})

test('what is hidden, and a group that is left out, are not counted', async () => {
  db.run("INSERT INTO guide_channels (channel_id, hidden) VALUES ('l3', 1)")
  db.run("INSERT INTO guide_hidden_groups (group_id) VALUES ('p:live:More')")
  app.changed(['chanPrefs'])
  await agree('with something hidden')
  assert.equal(count(viewers[0], 'live', 'p:live:News'), 1)
})

test('counting puts together what the lists do, however names, years and matches overlap', () => {
  let seed = 7
  const pick = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  for (let round = 0; round < 300; round++) {
    const list = Array.from({ length: 1 + pick(14) }, (_, i) => ({
      id: 'x' + i, name: ['Heat', 'The Cat', 'Alone', '[]'][pick(4)] + ['', ' HD', ' 4K'][pick(3)], sourceId: 'p', group: '',
      year: [undefined, '1995', '1996', '2013'][pick(4)], tmdb: [undefined, undefined, 1, 2, 3][pick(5)], alone: !pick(6),
    }))
    const titles = new Titles()
    for (const x of list) titles.add({ ...x, key: vodKey(x.name, x.year) })
    const merged = mergeVod(list, 'hd', (x) => x.tmdb, (x) => x.alone)
    assert.equal(titles.size, merged.length, JSON.stringify(list))
  }
})

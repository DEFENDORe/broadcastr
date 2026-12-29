// What is kept as a profile's settings, and what a source is kept as: nothing that can't be, whatever was sent.
// And what is told to whom from it: a kids profile's titles, and the ports an IPTV app is told.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-prefs-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
const entry = join(dir, 'all.ts')
writeFileSync(entry, [
  ['UserData', 'data/userdata'], ['Catalog', 'data/catalog'], ['TitlesHere', 'data/titlesHere'], ['XtreamApi', 'api/xtream'],
].map(([name, file]) => `export { ${name} } from ${JSON.stringify(join(src, file))}`).join('\n')
  + "\nexport { DEFAULT_PREFS, PREF_KEYS, listChange } from '@broadcastr/core/prefs'")
const out = join(dir, 'all.mjs')
buildSync({
  entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  absWorkingDir: src, nodePaths: [join(src, '../../../node_modules')], define: { __TMDB_KEY__: '""' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
const { UserData, Catalog, TitlesHere, XtreamApi, DEFAULT_PREFS, PREF_KEYS, listChange } = await import(pathToFileURL(out).href)

/** One profile, with this stored */
function profile (stored) {
  const row = { prefs: stored === undefined ? null : typeof stored === 'string' ? stored : JSON.stringify(stored) }
  const told = []
  const data = new UserData({
    db: { get: () => row, run: (_sql, prefs) => { row.prefs = prefs } },
    settings: { combineVariants: true, qualityPref: 'hd', hideNoGuide: false },
    events: { send: (ev, user) => told.push([ev.tables.join(), user]) },
    versions: {},
  }, {})
  return { data, row, told }
}

test('a setting only takes a value it can have, and one there isn\'t is left out', () => {
  const { data, row } = profile()
  data.setPrefs('u', { sportsLeaguesSeen: null, theme: 'pink', hideAdult: 'yes', guidePxPerHour: 1e9, nonsense: 1,
    lang: 'fr', sportsTeams: ['hockey/nhl:10', 7, 'hockey/nhl:10'], spoilerDays: ['2026-12-18', '<b>'],
    sportsLeagues: ['hockey/nhl', '../../x'], guideRowHeight: NaN })
  const p = data.prefs('u')
  assert.deepEqual(
    [p.theme, p.hideAdult, p.guidePxPerHour, p.lang, p.guideRowHeight], ['dark', false, 1500, 'fr', 64]
  )
  assert.deepEqual(
    [p.sportsTeams, p.spoilerDays, p.sportsLeagues], [['hockey/nhl:10'], ['2026-12-18'], ['hockey/nhl']]
  )
  assert.ok(!row.prefs.includes('nonsense'))
})

test('every setting there is can be saved as it is by default', () => {
  assert.deepEqual([...PREF_KEYS].sort(), Object.keys(DEFAULT_PREFS).sort())
  const { data } = profile({ ...DEFAULT_PREFS, theme: 'light' })
  assert.deepEqual(data.prefs('u'), { ...DEFAULT_PREFS, theme: 'light' })
})

test('a profile with something broken in it is itself again, and can be saved', () => {
  const { data } = profile({ sportsLeaguesSeen: null, sportsLeagues: 'all', lang: 'de', hideAdult: true })
  assert.equal(data.prefs('u').lang, 'de')
  assert.deepEqual(data.prefs('u').sportsLeagues, DEFAULT_PREFS.sportsLeagues)
  assert.equal(data.setPrefs('u', { hideAdult: false }).hideAdult, false)
  assert.equal(profile('{"theme":').data.prefs('u').theme, 'dark')
  assert.equal(profile('null').data.prefs('u').theme, 'dark')
  assert.equal(profile({}).data.setPrefs('u', null).theme, 'dark')
})

test('a device that has not heard of the teams added on another leaves them there', () => {
  const { data } = profile({ sportsTeams: ['a', 'b'] })
  // Both devices know a and b: one adds c, then the other, still with the old list, takes a off and adds d
  data.setPrefs('u', { lists: { sportsTeams: listChange(['a', 'b'], ['a', 'b', 'c']) } })
  data.setPrefs('u', { lists: { sportsTeams: listChange(['a', 'b'], ['b', 'd']) } })
  assert.deepEqual(data.prefs('u').sportsTeams, ['b', 'c', 'd'])
  data.setPrefs('u', { lists: { sportsTeams: { add: 'x', remove: null }, theme: { add: ['x'] }, spoilerDays: 5 } })
  assert.deepEqual([data.prefs('u').sportsTeams, data.prefs('u').theme], [['b', 'c', 'd'], 'dark'])
})

test('the profile\'s pages are told of a change, and of nothing when there is none', () => {
  const { data, told } = profile()
  data.setPrefs('u', { lang: 'fr' })
  data.setPrefs('u', { lang: 'fr' })
  data.setPrefs('u', { theme: 'pink' })
  assert.deepEqual(told, [['prefs', 'u']])
})

test('a source always has a name and a kind, and one without a name breaks no list', () => {
  const kept = []
  const app = {
    reads () {}, paths: { data: dir }, db: { run: (_s, _id, json) => kept.push(JSON.parse(json)), all: () => [],
      docs: () => ({ get: () => undefined }) },
    source: () => undefined, sources: () => kept, invalidateSources () {}, limiter: { forget () {} }, changed () {},
  }
  const catalog = new Catalog(app, '')
  try {
    assert.equal(catalog.saveSource({ id: 'a', type: 'm3u', url: 'http://x/', enabled: true }).name, 'Playlist')
    assert.equal(catalog.saveSource({ id: 'b', type: 'm3u', name: '  Mine ' }).name, 'Mine')
    assert.throws(() => catalog.saveSource({ id: 'c', type: 'ftp', name: 'No' }), { status: 400 })
    assert.throws(() => catalog.saveSource({ id: 'c', name: 'No' }), { status: 400 })
    assert.equal(catalog.saveEpg({ id: 'g', url: 'http://x/', name: null }).name, 'Guide')
    kept.length = 0
    kept.push({ id: 'old', enabled: true }, { id: 'b', name: 'B', enabled: true })
    assert.deepEqual(catalog.enabledIds(), ['old', 'b'])
  } finally { catalog.close() }
})

test('a kids profile is offered no title as "in your library" that its lists leave out', () => {
  const titles = new Map([
    ['tmdb:1', [{ id: 'adult', kind: 'movie' }]],
    ['tmdb:2', [{ id: 'adult', kind: 'movie' }, { id: 'fine', kind: 'movie' }]],
  ])
  const it = {
    titles: () => titles,
    meta: { queries: { movie: (id) => ({ id }), kidsOk: (viewer, x) => !viewer.kids || x.id === 'fine' } },
  }
  const recs = [{ tmdbId: 1, kind: 'movie', title: 'One' }, { tmdbId: 2, kind: 'movie', title: 'Two' }]
  const ask = (viewer) => TitlesHere.prototype.inLibrary.call(it, recs, new Set(), viewer)
  assert.deepEqual(ask({ kids: true }), { 2: 'fine' })
  assert.deepEqual(ask({ kids: false }), { 1: 'adult', 2: 'adult' })
})

test('an IPTV app is told the port that goes with http or https', () => {
  const ask = (base) => {
    let got
    XtreamApi.prototype.account.call(
      { out: { base: () => base, appUsername: () => 'u' }, s: { tuners: { all: () => [] } } },
      { ctx: { query: new URLSearchParams(), json: (x) => { got = x.server_info } }, user: { id: 'u' } }
    )
    return [got.server_protocol, got.url, got.port, got.https_port]
  }
  assert.deepEqual(ask('https://tv.example.org:8443'), ['https', 'tv.example.org', '80', '8443'])
  assert.deepEqual(ask('https://tv.example.org'), ['https', 'tv.example.org', '80', '443'])
  assert.deepEqual(ask('http://192.168.1.5:7700'), ['http', '192.168.1.5', '7700', '443'])
})

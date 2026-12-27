// The guide's index of words while guides are read, again and again (src/import/words.ts): it stays right, in few
// pieces and as SQLite is used to, also in a database from before and after an import that was cut off. And what is
// made of event channels' names is only written where it changed.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-words-'))
const out = join(dir, 'words.mjs')
buildSync({
  stdin: {
    contents: `export { importXmltv, importEvents } from './import/xmltv'
      export { forgetProgrammes } from './import/forget'
      export { programmesWith } from './data/guideWords'
      export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { importXmltv, importEvents, forgetProgrammes, programmesWith, Db } = await import(pathToFileURL(out).href)
const HOUR = 3600_000
const db = new Db(join(dir, 'test.db'))
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
const report = { progress () {}, changed () {}, patchEpg () {} }
const CHANNELS = 60
const stamp = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
function guide (round) {
  const from = Math.floor(Date.now() / HOUR) * HOUR
  const file = join(dir, 'guide.xml')
  let x = '<tv>'
  for (let c = 0; c < CHANNELS; c++) x += `<channel id="c${c}"><display-name>Channel ${c}</display-name></channel>`
  for (let c = 0; c < CHANNELS; c++) {
    for (let i = 0; i < 100; i++) {
      x += `<programme start="${stamp(from + i * HOUR)}" stop="${stamp(from + (i + 1) * HOUR)}" channel="c${c}">`
        + `<title>Show${i} round${round}</title><desc>about number${(c * 131 + i * 17) % 4000} and more</desc></programme>`
    }
  }
  writeFileSync(file, x + '</tv>')
  return { id: 'g', filePath: file, lastSync: 1 }
}
const settings = () => Object.fromEntries(db.all("SELECT k, v FROM programmes_words_config WHERE k <> 'version'")
  .map((r) => [r.k, r.v]))
const pieces = () => db.get('SELECT COUNT(DISTINCT segid) n FROM programmes_words_idx').n
const pages = () => db.get('SELECT COUNT(*) n FROM programmes_words_data').n
/** As SQLite has them itself */
const USUAL = { automerge: 4, crisismerge: 16, usermerge: 4 }
let first = 0
const sound = () => db.exec("INSERT INTO programmes_words (programmes_words, rank) VALUES ('integrity-check', 1)")

test('read again and again, the index is right, in few pieces, and joins them by itself again', async () => {
  db.tx(() => {
    const add = db.raw.prepare("INSERT INTO channels (id, source_id, name, grp, tvg_id) VALUES (?, 's', ?, 'G', ?)")
    for (let c = 0; c < CHANNELS; c++) add.run('ch' + c, 'Channel ' + c, 'c' + c)
  })
  for (let round = 1; round <= 6; round++) {
    await importXmltv(db, guide(round), report)
    assert.equal(db.get('SELECT COUNT(*) n FROM programmes').n, CHANNELS * 100)
    assert.ok(pieces() <= 1, `${pieces()} pieces after ${round}`)
    const size = pages()
    if (round === 1) first = size
    assert.ok(size < first * 4, `${size} pages, after ${first} the first time: what has gone is not kept`)
    assert.deepEqual(settings(), USUAL)
    assert.equal(programmesWith(db, `show55 round${round}`, Date.now(), 100).length, CHANNELS)
    assert.equal(programmesWith(db, `round${round - 1}`, Date.now(), 100).length, 0, 'nothing is found of the last one')
  }
  sound()
})

test('cut off in the middle, the next one puts it right', async () => {
  db.exec("INSERT INTO programmes_words (programmes_words, rank) VALUES ('automerge', 0), ('crisismerge', 1000)")
  assert.equal(settings().automerge, 0)
  await forgetProgrammes(db, 'start > ?', Date.now() + 50 * HOUR)
  assert.deepEqual(settings(), USUAL)
  assert.equal(programmesWith(db, 'show80', Date.now(), 100).length, 0)
  assert.equal(programmesWith(db, 'show20', Date.now(), 100).length, CHANNELS)
  sound()
  await assert.rejects(importXmltv(db, { id: 'g', filePath: join(dir, 'none.xml') }, report))
  assert.equal(settings().automerge, 4)
})

test("events: only what changed is written", () => {
  const day = new Date(Date.now() + 24 * HOUR)
  const name = (n, hour) => `EVENT ${n}: Alpha vs Beta @ ${day.toLocaleString('en', { month: 'short' })} ${day.getDate()} ${hour}:00 PM ET`
  const put = (id, called) =>
    db.run("INSERT OR REPLACE INTO channels (id, source_id, name, grp) VALUES (?, 's', ?, 'US| EVENTS')", id, called)
  const events = () => new Map(db.all("SELECT epg_key, id, start FROM programmes WHERE epg_key LIKE 'event|%'")
    .map((r) => [r.epg_key, r]))
  put('e1', name(1, 7))
  put('e2', name(2, 8))
  importEvents(db)
  const first = events()
  assert.equal(first.size, 2, 'both names say when')
  put('e2', name(2, 9))
  importEvents(db)
  const next = events()
  assert.equal(next.get('event|e1').id, first.get('event|e1').id, 'the one that is as it was is left alone')
  assert.equal(next.get('event|e2').start - first.get('event|e2').start, HOUR)
  db.run("DELETE FROM channels WHERE id = 'e1'")
  importEvents(db)
  assert.deepEqual([...events().keys()], ['event|e2'])
  sound()
})

// Coming from an earlier version and going back to one (src/db/schema.ts, src/backup/): the database ends the same
// whichever version it comes from, 0.2.0 can put back the backup made before the update, and a database that is newer
// than the program is said to be. The real code, no server.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'bcr-upgrade-'))
buildSync({
  stdin: {
    contents: `export { Db } from './db/sqlite'
      export { migrate, SCHEMA_VERSION } from './db/schema'
      export { applyBackup, makeBackup, unpack } from './backup/file'
      export { openDatabase } from './backup/open'`,
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lib.mjs'), logLevel: 'silent',
})
const { Db, migrate, SCHEMA_VERSION, applyBackup, makeBackup, unpack, openDatabase } =
  await import(pathToFileURL(join(dir, 'lib.mjs')).href)
after(() => rmSync(dir, { recursive: true, force: true }))

/** 0.2.0's, and the last one with `names` among the columns of library_files */
const RELEASED = 16, WITH_NAMES = 19

/** A database as the version that knew this many steps left it */
function at (version, name) {
  const db = new Db(join(dir, name), { migrate: false })
  const stop = new Error('enough')
  try {
    migrate({
      get: db.get.bind(db), all: db.all.bind(db), tx: db.tx.bind(db),
      exec (sql) { if (sql === `PRAGMA user_version = ${version + 1}`) throw stop; db.exec(sql) },
    })
  } catch (e) { if (e !== stop) throw e }
  assert.equal(db.get('PRAGMA user_version').user_version, version)
  return db
}
const file = (db, path, more = '') => db.run(
  `INSERT OR REPLACE INTO library_files (library_id, path, item_id, kind, size, mtime${more && ', names'})
   VALUES ('l', ?, 'i', 'movie', 1, 1${more})`, path
)
const names = (db) =>
  db.all('SELECT path, read_by FROM library_names ORDER BY path').map((r) => `${r.path} ${r.read_by}`)

test('the database ends the same, from 0.2.0, from a copy that was tried out since, and made anew', () => {
  const made = (db) =>
    db.all('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name').map((r) => ({ ...r }))
  const released = at(RELEASED, 'released.db'), tried = at(WITH_NAMES, 'tried.db')
  const fresh = new Db(join(dir, 'fresh.db'))
  file(released, 'a')
  file(tried, 'a', ', 0')
  file(tried, 'b', ', 2')
  migrate(released)
  migrate(tried)
  assert.deepEqual(made(released), made(fresh))
  assert.deepEqual(made(tried), made(fresh))
  assert.deepEqual(names(released), [])
  assert.deepEqual(names(tried), ['b 2'], 'what was read is not read again')
  assert.equal(released.get('SELECT count(*) n FROM library_files').n, 1)
  // A file written by a version that knows nothing of it, as after going back, is read anew after the next update
  file(tried, 'b')
  assert.deepEqual(names(tried), [])
  tried.run("INSERT INTO library_names (library_id, path, read_by) VALUES ('l', 'a', 2)")
  tried.run("DELETE FROM library_files WHERE path = 'a'")
  assert.deepEqual(names(tried), [])
  for (const db of [released, tried, fresh]) db.close()
})

test('0.2.0 finds every column it has in the backup made before the update', () => {
  const before = at(RELEASED, 'was.db'), now = new Db(join(dir, 'now.db'))
  const tables = before.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    // (left out of backups, or made of another)
    .map((t) => t.name).filter((t) => !/^(programmes|epg_channels|tmdb|probes)/.test(t))
  const columns = (db, t) => db.all(`PRAGMA table_info(${t})`).map((c) => c.name).sort()
  for (const t of tables) assert.deepEqual(columns(now, t), columns(before, t), `${t}: 0.2.0 asks its backup for each`)
  before.close()
  now.close()
})

test('a backup goes back into a database that has more columns, and one that has fewer', () => {
  const old = at(RELEASED, 'backed.db')
  old.run("INSERT INTO users (id, name, role, created) VALUES ('u', 'Back', 'admin', 1)")
  file(old, 'a')
  old.close()
  const kept = makeBackup(join(dir, 'backed.db'), join(dir, 'kept'), dir, 'update')
  const ready = join(dir, 'ready.db')
  unpack(join(dir, 'kept', kept.name), ready)
  const db = new Db(join(dir, 'later.db'))
  db.exec('ALTER TABLE users ADD COLUMN later TEXT; ALTER TABLE groups DROP COLUMN sort')
  applyBackup(db, ready, false, dir)
  assert.equal(db.get('SELECT name FROM users').name, 'Back')
  assert.equal(db.get('SELECT count(*) n FROM library_files').n, 1)
  db.close()
})

test('a database a newer version has changed: said in the log every time, and to an admin once', () => {
  const data = join(dir, 'data')
  mkdirSync(data)
  const paths = { data, db: join(data, 'broadcastr.db'), backups: join(data, 'backups'), tmp: data, recordings: data }
  const open = () => {
    const said = []
    const { db, notice } = openDatabase(paths, (level, text) => said.push(text))
    return { db, notice, said: said.join('\n') }
  }
  let now = open()
  assert.equal(now.notice, undefined)
  now.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
  now.db.close()
  for (const times of [1, 2]) {
    now = open()
    assert.match(now.said, /newer version/)
    assert.match(now.notice.text, /Before an update/, `until an admin has seen it (${times})`)
    if (times === 2) now.notice.told()
    now.db.close()
  }
  now = open()
  assert.match(now.said, /newer version/)
  assert.equal(now.notice, undefined)
  now.db.close()
})

// The database wrapper (src/db/sqlite.ts): what is done in one go stays all or nothing, also after the database
// was too busy to begin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-sqlite-'))
const out = join(dir, 'sqlite.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/db/sqlite.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { Db } = await import(pathToFileURL(out).href)

test('a transaction that could not begin leaves the next ones whole', () => {
  const file = join(dir, 'test.db')
  const db = new Db(file, { migrate: false })
  const other = new Db(file, { migrate: false })
  db.exec('CREATE TABLE things (name TEXT); PRAGMA busy_timeout = 50')
  const names = () => db.all('SELECT name FROM things').map((r) => r.name)

  // Somebody else is writing, for longer than this one waits
  other.exec('BEGIN IMMEDIATE')
  assert.throws(() => db.tx(() => db.run('INSERT INTO things VALUES (?)', 'never')), /locked/)
  other.exec('COMMIT')

  assert.throws(() => db.tx(() => {
    db.run('INSERT INTO things VALUES (?)', 'half')
    throw new Error('the second step failed')
  }), /second step/)
  assert.deepEqual(names(), [], 'the first step is taken back with it')

  db.tx(() => {
    db.run('INSERT INTO things VALUES (?)', 'one')
    db.tx(() => db.run('INSERT INTO things VALUES (?)', 'two'))
  })
  assert.deepEqual(names(), ['one', 'two'], 'and what goes well is kept, one inside another too')
  db.close()
  other.close()
  rmSync(dir, { recursive: true, force: true })
})

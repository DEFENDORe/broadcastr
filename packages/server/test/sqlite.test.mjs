// The database wrapper (src/db/sqlite.ts): what is done in one go stays all or nothing, also after the database
// was too busy to begin.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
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

after(() => rmSync(dir, { recursive: true, force: true }))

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
})

test('what was written does not leave its file as large as the largest import was', () => {
  const file = join(dir, 'wal.db')
  const db = new Db(file, { migrate: false })
  db.exec('CREATE TABLE things (name TEXT)')
  db.tx(() => { for (let i = 0; i < 60; i++) db.run('INSERT INTO things VALUES (?)', 'x'.repeat(1e6)) })
  assert.ok(statSync(file + '-wal').size > 50e6)
  db.run('INSERT INTO things VALUES (?)', 'one more')
  assert.ok(statSync(file + '-wal').size <= 33 * 1024 * 1024)
  db.close()
})

test('an import that writes without a break lets the server write in between', async () => {
  const file = join(dir, 'turns.db')
  const db = new Db(file, { migrate: false })
  db.exec('CREATE TABLE things (name TEXT)')
  // (the thread's writes take a fifth of a second each, on purpose: longer, and SQLite asks again too seldom to find
  // the moment between two of them)
  const turns = join(dir, 'turns.mjs')
  buildSync({
    stdin: {
      contents: `import { Db } from './db/sqlite'
        import { letOthers } from './db/turns'
        import { parentPort, workerData } from 'node:worker_threads'
        const db = new Db(workerData, { migrate: false })
        const until = Date.now() + 5000
        while (Date.now() < until) {
          db.tx(() => {
            db.run('INSERT INTO things VALUES (1)')
            for (const end = Date.now() + 200; Date.now() < end;);
          })
          await letOthers()
        }
        db.close()`,
      resolveDir: join(root, 'packages/server/src'),
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile: turns, logLevel: 'silent',
  })
  let over = false
  const worker = new Worker(turns, { workerData: file })
  const ended = new Promise((resolve, reject) => { worker.on('exit', resolve); worker.on('error', reject) })
    .then(() => { over = true })
  await new Promise((r) => setTimeout(r, 300))
  let longest = 0
  while (!over) {
    const began = performance.now()
    db.run('INSERT INTO things VALUES (2)')
    longest = Math.max(longest, performance.now() - began)
    await new Promise((r) => setTimeout(r, 20))
  }
  await ended
  // (what is under way when it asks, and until it asks again; waiting for two of them or more was the rule before)
  assert.ok(longest < 450, `${longest} ms`)
  db.close()
})

// Backups: what is in one, which are kept, going back to one on a running server, and a database
// that turns out to be broken when the server starts.
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import * as esbuild from 'esbuild'

const SERVER = 7751
const base = `http://127.0.0.1:${SERVER}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const path = (p) => fileURLToPath(new URL(p, import.meta.url))

let dir, data, backups, server, cookie = '', out = ''
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  // (only the sign-in: the server also hands out a cookie per device)
  cookie = r.headers.getSetCookie().find((c) => c.startsWith('bcr_session='))?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 25_000) {
  const end = Date.now() + ms
  for (;;) {
    if (await fn().catch(() => false)) return
    if (Date.now() > end) assert.fail(`timed out: ${what}\n${out}`)
    await sleep(150)
  }
}
const status = async () => (await fetch(base + '/api/status')).json()
async function start () {
  server = spawn(process.execPath, [
    path('../dist/server.mjs'),
    '--port',
    String(SERVER),
    '--host',
    '127.0.0.1',
    '--data',
    data,
  ])
  for (const s of [server.stdout, server.stderr]) s.on('data', (d) => { out += d })
  await until('the server', status)
}
async function stop () {
  const gone = new Promise((r) => server.once('exit', r))
  server.kill()
  await gone
}
const names = async () => (await api('GET', '/api/status')).users.map((u) => u.name).sort()
const list = async () => (await api('GET', '/api/admin/backups')).list
const addUser = (name) => api('POST', '/api/users', { name, role: 'user' })
async function restore (name) {
  const { started } = await status()
  await api('POST', '/api/admin/backups/restore', { name })
  await until('the server to come back', async () => (await status()).started !== started)
}

let file
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-backup-'))
  data = join(dir, 'data')
  backups = join(data, 'backups')
  const bundle = join(dir, 'file.mjs')
  await esbuild.build({
    entryPoints: [path('../src/backup/file.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundle,
    logLevel: 'error',
  })
  file = await import(bundle)
  await start()
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
})
after(async () => {
  if (server?.exitCode === null) await stop()
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('keeps the last week, one a week for a month, and a few of the others', () => {
  const day = 86400_000
  const now = Date.UTC(2026, 11, 16, 4)
  // As it happens: one every night for a hundred nights, tidied up each time
  let kept = []
  for (let d = 100; d >= 0; d--) {
    kept.push({ name: String(d), kind: 'nightly', made: now - d * day })
    const old = new Set(file.outdated(kept))
    kept = kept.filter((b) => !old.has(b))
  }
  const ages = kept.map((b) => Number(b.name)).sort((a, b) => a - b)
  assert.deepEqual(ages.slice(0, 7), [0, 1, 2, 3, 4, 5, 6])
  assert.ok(ages.length >= 10 && ages.length <= 12, ages.join(' '))
  assert.ok(ages.at(-1) >= 24 && ages.at(-1) < 36, ages.join(' '))
  const byHand = Array.from({ length: 8 }, (_, i) => ({ name: 'm' + i, kind: 'manual', made: now - i * day }))
  assert.deepEqual(file.outdated(byHand).map((b) => b.name), ['m5', 'm6', 'm7'])
})

test('a backup has what people made, not the guide, and only its owner can read it', async () => {
  const db = new DatabaseSync(join(data, 'broadcastr.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.prepare('INSERT INTO tmdb (id, data, fetched) VALUES (?, ?, ?)').run('x', '{}', 1)
  db.close()
  await api('POST', '/api/admin/backups')
  const [b] = await list()
  assert.equal(b.kind, 'manual')
  const unpacked = join(dir, 'look.db')
  writeFileSync(unpacked, gunzipSync(readFileSync(join(backups, b.name))))
  const look = new DatabaseSync(unpacked)
  assert.equal(look.prepare('SELECT count(*) n FROM users').get().n, 1)
  assert.equal(look.prepare('SELECT count(*) n FROM tmdb').get().n, 0)
  look.close()
  if (process.platform !== 'win32') assert.equal(statSync(join(backups, b.name)).mode & 0o077, 0)
  assert.deepEqual(readdirSync(join(data, 'tmp')).filter((f) => f.includes('backup')), [])
})

test('going back: what came later is gone, recordings stay, and the one who did it is still signed in', async () => {
  const [good] = await list()
  await addUser('Later')
  // A recording made since, and one that was deleted since
  mkdirSync(join(data, 'recordings'), { recursive: true })
  writeFileSync(join(data, 'recordings', 'new.ts'), 'x')
  const db = new DatabaseSync(join(data, 'broadcastr.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  const rec = {
    id: 'new',
    title: 'New one',
    channelName: 'A',
    channelId: 'a',
    started: 5,
    bytes: 1,
    file: 'new.ts',
    status: 'done',
  }
  db.prepare('INSERT INTO recordings (id, data, started, status) VALUES (?, ?, ?, ?)').run(
    'new',
    JSON.stringify(rec), 5, 'done'
  )
  db.close()
  assert.deepEqual(await names(), ['Admin', 'Later'])
  await restore(good.name)
  assert.deepEqual(await names(), ['Admin'])
  assert.deepEqual((await api('GET', '/api/recordings')).map((r) => r.title), ['New one'])
  const undo = (await list()).find((b) => b.kind === 'restore')
  assert.ok(undo, 'how it was before is kept')
  await restore(undo.name)
  assert.deepEqual(await names(), ['Admin', 'Later'])
  assert.ok(!existsSync(join(data, 'restore.db')))
})

test('a backup that is no good is turned down, and nothing stops', async () => {
  const id = (await status()).serverId
  const bad = `broadcastr-${id}-20200101T000000-manual.db.gz`
  const [good] = (await list()).filter((b) => b.kind === 'manual')
  const { started } = await status()
  const tries = [
    ['half a file', readFileSync(join(backups, good.name)).subarray(0, 900)],
    ['something else', gzipSync('not a database at all'.repeat(500))],
  ]
  // One from a version that doesn't exist yet
  const newer = join(dir, 'newer.db')
  writeFileSync(newer, gunzipSync(readFileSync(join(backups, good.name))))
  const db = new DatabaseSync(newer)
  db.exec('PRAGMA user_version = 999')
  db.close()
  tries.push(['a newer one', gzipSync(readFileSync(newer))])
  for (const [what, bytes] of tries) {
    writeFileSync(join(backups, bad), bytes)
    await assert.rejects(api('POST', '/api/admin/backups/restore', { name: bad }), { status: 400 }, what)
  }
  rmSync(join(backups, bad))
  for (const name of ['../broadcastr.db', bad, '']) {
    await assert.rejects(api('POST', '/api/admin/backups/restore', { name }), { status: 404 })
  }
  await sleep(700)
  assert.equal((await status()).started, started)
  assert.deepEqual(await names(), ['Admin', 'Later'])
})

test('only an admin sees or restores backups', async () => {
  const mine = cookie
  cookie = ''
  await assert.rejects(api('GET', '/api/admin/backups'), { status: 401 })
  const later = (await status()).users.find((u) => u.name === 'Later')
  await api('POST', '/api/login', { userId: later.id })
  await assert.rejects(api('GET', '/api/admin/backups'), { status: 403 })
  await assert.rejects(api('POST', '/api/admin/backups/restore', { name: 'x' }), { status: 403 })
  cookie = mine
})

test('a second folder gets a copy, and one that cannot be reached does not cost the backup', async () => {
  const second = join(dir, 'other drive')
  await api('PATCH', '/api/admin/settings', { backupCopyDir: second })
  await api('POST', '/api/admin/backups')
  assert.equal(readdirSync(second).length, 1)
  const had = readdirSync(backups).length
  writeFileSync(join(dir, 'a file'), '')
  await api('PATCH', '/api/admin/settings', { backupCopyDir: join(dir, 'a file', 'sub') })
  await sleep(1100)
  await api('POST', '/api/admin/backups')
  const s = await api('GET', '/api/admin/backups')
  assert.ok(s.copyError)
  assert.equal(s.error, '')
  assert.equal(readdirSync(backups).length, had + 1)
})

test('what a backup that was cut short left behind is gone when the server starts, and nothing else is', async () => {
  const { serverId } = await status()
  const tmp = join(data, 'tmp')
  const shared = join(dir, 'shared drive')
  mkdirSync(shared)
  const half = `broadcastr-${serverId}-20260101T040000-nightly.db.gz.part`
  const theirs = 'broadcastr-another1-20260101T040000-nightly.db.gz.part'
  // (a running server has a folder there for an iPhone's films, which goes when it stops)
  const left = () => [tmp, backups, shared].map((d) =>
    readdirSync(d).filter((f) => !f.endsWith('.gz') && f !== 'hls').sort())
  await stop()
  for (const f of ['backup-4711-1767240000000.db', 'backup-4711-1767240000000.db-journal', 'restore-check.db']) {
    writeFileSync(join(tmp, f), 'a copy of the database')
  }
  for (const f of ['backup-notes.db', 'backup-1-2.db.txt']) writeFileSync(join(tmp, f), "somebody's own")
  for (const d of [backups, shared]) {
    for (const f of [half, theirs, 'holiday.part']) writeFileSync(join(d, f), 'half a backup')
  }
  const kept = left()[0].filter((f) => !/^backup-4711|^restore-check/.test(f))
  await start()
  assert.deepEqual(left(), [kept, ['holiday.part', theirs].sort(), ['holiday.part', half, theirs].sort()])
  // A folder that may be on another drive is looked at when the next copy goes there, not when the server starts
  await api('PATCH', '/api/admin/settings', { backupCopyDir: shared })
  await api('POST', '/api/admin/backups')
  assert.deepEqual(left(), [kept, ['holiday.part', theirs].sort(), ['holiday.part', theirs].sort()])
  assert.equal(readdirSync(shared).filter((f) => f.endsWith('.gz')).length, 1)
  for (const f of ['holiday.part', theirs]) rmSync(join(backups, f))
  for (const f of ['backup-notes.db', 'backup-1-2.db.txt']) rmSync(join(tmp, f))
})

test('a broken database: the server starts with the latest good backup and keeps the broken file', async () => {
  await stop()
  const db = join(data, 'broadcastr.db')
  for (const end of ['-wal', '-shm']) rmSync(db + end, { force: true })
  writeFileSync(db, Buffer.alloc(200_000, 7))
  // The newest backup is broken too: the one before it has to do
  const id = readdirSync(backups)[0].split('-')[1]
  writeFileSync(join(backups, `broadcastr-${id}-20991231T000000-nightly.db.gz`), 'broken')
  await start()
  assert.deepEqual(await names(), ['Admin', 'Later'])
  assert.equal((await api('GET', '/api/me')).user.name, 'Admin')
  assert.ok(readdirSync(data).some((f) => f.startsWith('broadcastr-damaged-')))
  assert.ok(!existsSync(join(data, 'restore.db')))
})

test('a database or a backup from before the first release is turned down, and left as it is', async () => {
  const id = (await status()).serverId
  const [good] = (await list()).filter((b) => b.kind === 'manual')
  const old = join(dir, 'old.db')
  writeFileSync(old, gunzipSync(readFileSync(join(backups, good.name))))
  const db = new DatabaseSync(old)
  db.exec('PRAGMA user_version = 12')
  db.close()
  const name = `broadcastr-${id}-20200101T000000-manual.db.gz`
  writeFileSync(join(backups, name), gzipSync(readFileSync(old)))
  await assert.rejects(api('POST', '/api/admin/backups/restore', { name }), (e) =>
    e.status === 400 && /before the first release/.test(e.message))
  rmSync(join(backups, name))
  // A server started with such a database says so and stops
  const theirs = join(dir, 'old server')
  mkdirSync(theirs)
  writeFileSync(join(theirs, 'broadcastr.db'), readFileSync(old))
  const r = spawnSync(process.execPath, [
    path('../dist/server.mjs'), '--port', String(SERVER + 100), '--host', '127.0.0.1', '--data', theirs,
  ], { encoding: 'utf8', timeout: 20_000 })
  assert.notEqual(r.status, 0)
  assert.equal(r.signal, null)
  assert.match(r.stdout + r.stderr, /before its first release/)
  const kept = new DatabaseSync(join(theirs, 'broadcastr.db'))
  assert.equal(kept.prepare('PRAGMA user_version').get().user_version, 12)
  kept.close()
})

/** What the first release kept for each profile, and what has come since: taken out, and put back as it was */
const SINCE = [
  'chan_looks', 'epg_shifts', 'list_order', 'guide_channels', 'guide_order', 'guide_groups', 'guide_group_items',
  'guide_hidden_groups', 'sign_ins', 'library_names',
]
const FIRST_RELEASE = `
  CREATE TABLE chan_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel_id TEXT NOT NULL,
    hidden INTEGER, sort REAL, first INTEGER, PRIMARY KEY (user_id, channel_id)
  );
  CREATE TABLE my_groups (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    name TEXT NOT NULL, sort INTEGER NOT NULL
  );
  CREATE INDEX my_groups_user ON my_groups (user_id, kind);
  CREATE TABLE my_group_items (
    group_id TEXT NOT NULL REFERENCES my_groups(id) ON DELETE CASCADE, item_id TEXT NOT NULL, added INTEGER NOT NULL,
    PRIMARY KEY (group_id, item_id)
  );
`

test('a database from an earlier release is backed up as it was, then brought up to date', async () => {
  const [good] = (await list()).filter((b) => b.kind === 'manual')
  const theirs = join(dir, 'earlier server')
  mkdirSync(theirs)
  const db = join(theirs, 'broadcastr.db')
  writeFileSync(db, gunzipSync(readFileSync(join(backups, good.name))))
  // As the first release left it: without what came since, and with what each profile had chosen for itself
  const old = new DatabaseSync(db)
  for (const t of SINCE) old.exec(`DROP TABLE ${t}`)
  old.exec(FIRST_RELEASE)
  const users = old.prepare('SELECT id, role FROM users ORDER BY created, rowid').all()
  const admin = users.find((u) => u.role === 'admin').id
  const other = users.find((u) => u.id !== admin)?.id ?? admin
  const pref = old.prepare('INSERT INTO chan_prefs (user_id, channel_id, hidden, sort, first) VALUES (?, ?, ?, ?, ?)')
  pref.run(admin, 'hidden-by-admin', 1, null, null)
  pref.run(admin, 'first-by-admin', null, 2, 1)
  if (other !== admin) pref.run(other, 'hidden-by-another', 1, null, null)
  old.prepare('INSERT INTO my_groups (id, user_id, kind, name, sort) VALUES (?, ?, ?, ?, ?)')
    .run('g1', admin, 'live', 'Late night', 1)
  old.prepare('INSERT INTO my_group_items (group_id, item_id, added) VALUES (?, ?, ?)').run('g1', 'a-channel', 1)
  old.prepare('UPDATE users SET prefs = ? WHERE id = ?').run(JSON.stringify({ qualityPref: 'low' }), admin)
  old.prepare("DELETE FROM kv WHERE key = 'lineupIsServers'").run()
  old.exec('PRAGMA user_version = 13')
  old.close()
  let said = ''
  const later = spawn(process.execPath, [
    path('../dist/server.mjs'), '--port', String(SERVER + 100), '--host', '127.0.0.1', '--data', theirs,
  ])
  for (const s of [later.stdout, later.stderr]) s.on('data', (d) => { said += d })
  const gone = new Promise((r) => later.once('exit', r))
  try {
    await until('the server with the earlier database: ' + said, async () => {
      if (later.exitCode !== null) throw assert.fail('it stopped: ' + said)
      return (await fetch(`http://127.0.0.1:${SERVER + 100}/api/status`)).ok
    })
  } finally {
    later.kill()
    await gone
  }
  const [kept] = readdirSync(join(theirs, 'backups')).filter((f) => f.endsWith('-update.db.gz'))
  assert.ok(kept, 'no backup was made before the database was changed')
  const copy = join(dir, 'kept.db')
  writeFileSync(copy, gunzipSync(readFileSync(join(theirs, 'backups', kept))))
  const before = new DatabaseSync(copy)
  assert.equal(before.prepare('PRAGMA user_version').get().user_version, 13)
  assert.deepEqual(before.prepare('SELECT name FROM users').all().map((u) => u.name).sort(), await names())
  assert.equal(before.prepare('SELECT COUNT(*) n FROM chan_prefs').get().n, other === admin ? 2 : 3)
  before.close()
  // What the first admin had chosen is the server's now, for everybody; nobody else's is
  const now = new DatabaseSync(db)
  assert.ok(now.prepare('PRAGMA user_version').get().user_version > 13)
  assert.deepEqual(
    now.prepare('SELECT channel_id, hidden, first FROM guide_channels ORDER BY channel_id').all().map((r) => ({ ...r })),
    [{ channel_id: 'first-by-admin', hidden: null, first: 1 }, { channel_id: 'hidden-by-admin', hidden: 1, first: null }]
  )
  assert.deepEqual(now.prepare('SELECT name FROM guide_groups').all().map((r) => r.name), ['Late night'])
  assert.deepEqual(now.prepare('SELECT item_id FROM guide_group_items').all().map((r) => r.item_id), ['a-channel'])
  // (the order of somebody's Favourites stays theirs)
  assert.deepEqual(
    now.prepare("SELECT item_id FROM list_order WHERE user_id = ? AND list = 'fav'").all(admin).map((r) => r.item_id),
    ['first-by-admin']
  )
  const settings = JSON.parse(now.prepare("SELECT value FROM kv WHERE key = 'serverSettings'").get().value)
  assert.equal(settings.qualityPref, 'low')
  for (const t of ['chan_prefs', 'my_groups']) {
    assert.equal(now.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(t), undefined, t)
  }
  now.close()
})

test('moving to another computer: a new server takes over from the backups of the old one', async () => {
  await api('PATCH', '/api/admin/settings', { backupCopyDir: '' })
  // (the numbers other apps know the channels by)
  const numbers = (run) => {
    const db = new DatabaseSync(join(data, 'broadcastr.db'))
    try { return run(db) } finally { db.close() }
  }
  numbers((db) => db.exec("INSERT INTO out_ids (n, item_id) VALUES (4321, 'a channel')"))
  await api('POST', '/api/admin/backups')
  const { serverId } = await status()
  await stop()
  const old = backups
  data = join(dir, 'new computer')
  cookie = ''
  await start()
  await api('POST', '/api/setup', { name: 'Somebody', password: 'other' })
  assert.notEqual((await status()).serverId, serverId)
  await api('PATCH', '/api/admin/settings', { backupCopyDir: old })
  const theirs = (await list()).find((b) => b.other && b.kind === 'manual')
  await restore(theirs.name)
  assert.deepEqual(await names(), ['Admin', 'Later'])
  assert.equal((await status()).serverId, serverId)
  assert.equal(numbers((db) => db.prepare("SELECT n FROM out_ids WHERE item_id = 'a channel'").get())?.n, 4321)
  // The profile made to set this one up is gone, and so is its sign-in: the old password opens it
  await assert.rejects(api('GET', '/api/me'), { status: 401 })
  const admin = (await status()).users.find((u) => u.name === 'Admin')
  await api('POST', '/api/login', { userId: admin.id, password: 'pw' })
  assert.equal((await api('GET', '/api/me')).user.name, 'Admin')
})

// The TMDB key a copy comes with, and an admin's own (src/data/tmdbKey.ts); and that what TMDB said, and its pictures,
// are not kept for longer than its terms allow (Meta.forgetOld, Images.forgetOld).
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { buildSync } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SERVER = 7783
const base = `http://127.0.0.1:${SERVER}`
const DAY = 86400_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), 'bcr-tmdb-'))
const code = mkdtempSync(join(tmpdir(), 'bcr-tmdb-code-'))
let server
const jar = new Map()
/** The keys the pretend TMDB was asked with, and the one it refuses */
const asked = []
let refused = ''
const tmdb = createServer((req, res) => {
  const key = new URL(req.url, 'http://x').searchParams.get('api_key')
  asked.push(key)
  res.statusCode = key === refused ? 401 : 200
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ results: [] }))
})

const api = async (method, path, body) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie: [...jar].map((c) => c.join('=')).join('; ') },
    body: body ? JSON.stringify(body) : undefined,
  })
  for (const c of r.headers.getSetCookie()) jar.set(...c.split(';')[0].split('='))
  return { ok: r.ok, text: await r.text() }
}
const settings = async (patch) => {
  if (patch) await api('PATCH', '/api/admin/settings', patch)
  return JSON.parse((await api('GET', '/api/admin/settings')).text)
}
const search = () => api('GET', '/api/meta/search?kind=movie&q=anything')

/** One file of the server's by itself */
const load = async (file, name, define) => {
  const outfile = join(code, name + '.mjs')
  buildSync({
    entryPoints: [join(root, 'packages/server/src', file)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    define,
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

before(async () => {
  await new Promise((r) => tmdb.listen(0, '127.0.0.1', r))
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dir],
    { stdio: 'ignore', env: { ...process.env, BROADCASTR_TMDB_KEY: 'came-with-it' } }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break
    await sleep(250)
  }
  await api('POST', '/api/setup', { name: 'Admin' })
  await settings({ tmdbApi: `http://127.0.0.1:${tmdb.address().port}` })
})
after(async () => {
  tmdb.close()
  await cleanUp(server, dir)
  rmSync(code, { recursive: true, force: true })
})

test('a copy that came with a key uses it from the start, and shows it to nobody', async () => {
  const s = await settings()
  assert.equal(s.tmdbEnabled, true)
  assert.equal(s.tmdbIncluded, true)
  assert.equal(s.tmdbKey, '')
  assert.ok((await search()).ok)
  assert.equal(asked.at(-1), 'came-with-it')
  for (const path of ['/api/admin/settings', '/api/me', '/api/status', '/api/tmdb/status']) {
    assert.doesNotMatch((await api('GET', path)).text, /came-with-it/, path)
  }
})

test("an admin's own key goes before it, and without that it is used again", async () => {
  await settings({ tmdbKey: ' my-own ' })
  await search()
  assert.equal(asked.at(-1), 'my-own')
  await settings({ tmdbKey: '' })
  await search()
  assert.equal(asked.at(-1), 'came-with-it')
})

test('turned off, nothing is asked', async () => {
  await settings({ tmdbEnabled: false })
  const before = asked.length
  assert.equal((await search()).ok, false)
  assert.equal(asked.length, before)
  await settings({ tmdbEnabled: true })
})

test('should TMDB block it, that is said, and a key of their own helps at once', async () => {
  refused = 'came-with-it'
  assert.match((await search()).text, /the key broadcastr came with/)
  await settings({ tmdbKey: 'my-own' })
  assert.ok((await search()).ok)
  assert.equal(asked.at(-1), 'my-own')
})

test('the key is there only where it was built in', async () => {
  const none = await load('data/tmdbKey.ts', 'none')
  assert.equal(none.keyIncluded, false)
  assert.equal(none.tmdbOn({ tmdbEnabled: true, tmdbKey: '' }), false)
  const built = await load('data/tmdbKey.ts', 'built', { __TMDB_KEY__: '"built-in"' })
  assert.equal(built.tmdbKey({ tmdbKey: '' }), 'built-in')
  assert.equal(built.tmdbOn({ tmdbEnabled: true, tmdbKey: '' }), true)
})

test('what TMDB said goes after four months, but not the match or the age rating', async () => {
  const { Meta } = await load('data/meta.ts', 'meta')
  const { Db } = await load('db/sqlite.ts', 'sqlite')
  const db = new Db(join(code, 'art.db'))
  db.raw.exec('CREATE TABLE IF NOT EXISTS art (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  db.raw.exec('CREATE TABLE IF NOT EXISTS tmdb (id TEXT PRIMARY KEY, data TEXT NOT NULL, fetched INTEGER NOT NULL)')
  const meta = new Meta({ db, changed () {} }, {})
  const now = Date.now()
  const put = (a) => db.run('INSERT INTO art (id, data) VALUES (?, ?)', a.id, JSON.stringify(a))
  const old = now - 121 * DAY
  put({ id: 'old', tmdb: old, tmdbId: 7, manual: 7, cert: 'R', title: 'Old', plot: 'Something', poster: 'https://x/p.jpg' })
  put({ id: 'new', tmdb: now - 119 * DAY, tmdbId: 8, title: 'New' })
  // (not from TMDB: from the provider, and a title that was never to be matched)
  put({ id: 'provider', provider: old, title: 'Theirs' })
  put({ id: 'none', tmdb: old, tmdbMiss: true, manual: 'none', plot: 'Theirs' })
  db.run('INSERT INTO tmdb VALUES (?, ?, ?)', 'details:movie:7', '{}', old)
  db.run('INSERT INTO tmdb VALUES (?, ?, ?)', 'details:movie:8', '{}', now)
  assert.equal(meta.forgetOld(now), 1)
  assert.deepEqual(meta.art('old'), { id: 'old', tmdbId: 7, manual: 7, cert: 'R' })
  assert.equal(meta.art('new').title, 'New')
  assert.equal(meta.art('provider').title, 'Theirs')
  assert.equal(meta.art('none').plot, 'Theirs')
  assert.deepEqual(db.all('SELECT id FROM tmdb').map((r) => r.id), ['details:movie:8'])
  assert.equal(meta.forgetOld(now), 0)
  db.raw.close()
})

test('pictures go after three months in each folder', async () => {
  const { Images } = await load('http/images.ts', 'images')
  const images = join(code, 'cache', 'images'), artwork = join(code, 'cache', 'artwork')
  for (const folder of [images, artwork]) {
    mkdirSync(folder, { recursive: true })
    for (const [name, days] of [['old', 91], ['new', 89]]) {
      writeFileSync(join(folder, name), 'x')
      writeFileSync(join(folder, name + '.type'), 'image/jpeg')
      const at = new Date(Date.now() - days * DAY)
      utimesSync(join(folder, name + '.type'), at, at)
    }
  }
  assert.equal(await new Images({ paths: { images } }).forgetOld(), 1, 'one of a library')
  for (const folder of [images, artwork]) {
    assert.equal(existsSync(join(folder, 'old')) || existsSync(join(folder, 'old.type')), false)
    assert.equal(existsSync(join(folder, 'new')) && existsSync(join(folder, 'new.type')), true)
  }
})

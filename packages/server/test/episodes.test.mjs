// New episodes of favourite series (src/data/newEpisodes.ts): found after an import, new to each
// person until they open the show or begin the episode, and told on a phone only to who asked for it.
// The provider is the fake one; the ntfy server here is made up.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9955
const PHONE = 9956
const SERVER = 7761
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let provider, server, phone, dir, source, show
const notes = []
/** Somebody using the server, with their own sign-in */
function person () {
  let cookie = ''
  return async (method, url, body) => {
    const r = await fetch(base + url, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    })
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`)
    return text ? JSON.parse(text) : null
  }
}
const admin = person()
const kim = person()
async function until (what, fn, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(200)
  }
}
const stats = async (what = '') => (await fetch(`http://127.0.0.1:${PROVIDER}/stats${what}`)).json()
const fresh = async (who) => (await who('GET', '/api/vod?kind=series&group=new')).map((s) => s.fresh)
const category = async (who) => (await who('GET', '/api/groups?kind=series')).find((g) => g.key === 'new')
async function readAgain () {
  const { lastSync } = (await admin('GET', '/api/sources')).find((s) => s.id === source)
  await admin('POST', `/api/sources/${source}/refresh`)
  await until('the import', async () =>
    (await admin('GET', '/api/sources')).find((s) => s.id === source).lastSync > lastSync)
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-episodes-'))
  phone = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => { notes.push(JSON.parse(body)); res.end('{}') })
  }).listen(PHONE, '127.0.0.1')
  provider = spawn(
    process.execPath,
    [
      path('../../../scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider-episodes'),
    ],
    { stdio: 'ignore' }
  )
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    {
      stdio: 'ignore', env: { ...process.env, BROADCASTR_EPISODES_SECONDS: '1' },
    }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await until('the provider', async () => (await stats()).open === 0, 300_000)
  await admin('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await admin('PATCH', '/api/admin/settings', { notifyServer: `http://127.0.0.1:${PHONE}/` })
  await admin('POST', '/api/users', { name: 'Kim', role: 'user', password: 'pw' })
  const { users } = await admin('GET', '/api/status')
  const { id } = users.find((u) => u.name === 'Kim')
  await kim('POST', '/api/login', { id, userId: id, name: 'Kim', password: 'pw' })
  await admin('POST', '/api/sources', {
    name: 'Shows',
    type: 'xtream',
    enabled: true,
    server: `http://127.0.0.1:${PROVIDER}`,
    username: 'demo',
    password: 'demo',
    proxy: 'off',
    refresh: true,
  })
  show = (await until('the show', async () => {
    const l = await admin('GET', '/api/vod?kind=series&group=all')
    return l.length && l
  }))[0]
  source = show.sourceId
  await until('the import', async () => (await admin('GET', '/api/sources')).find((s) => s.id === source).lastSync)
})
after(async () => {
  provider?.kill()
  phone?.close()
  await cleanUp(server, dir)
})

test('the episodes a show has when it becomes a favourite are not news', { skip }, async () => {
  for (const who of [admin, kim]) await who('POST', '/api/favorites/toggle', { itemId: show.id, kind: 'series' })
  await admin('POST', '/api/notify', { on: ['episode'] })
  await kim('POST', '/api/notify', { on: ['reminder'] })
  await until('its episodes to be asked for', async () => (await stats()).seriesInfo > 0)
  await sleep(1500)
  assert.deepEqual(await fresh(admin), [])
  assert.equal(await category(admin), undefined)
  // Read again and nothing has changed: the provider isn't asked about the show
  const { seriesInfo } = await stats()
  await readAgain()
  await sleep(2500)
  assert.equal((await stats()).seriesInfo, seriesInfo)
})

test('a new one is found by the next import, and told to who wants to hear of it', { skip }, async () => {
  await stats('/air')
  await readAgain()
  await until('the new episode', async () => (await fresh(admin)).length)
  assert.deepEqual(await fresh(admin), [{ count: 1, season: 1, episode: 4 }])
  assert.equal((await category(kim)).count, 1)
  const note = await until('the phone', () => notes[0])
  assert.equal(note.title, 'Test Series')
  assert.equal(note.message, 'New episode: S1E4 · Later part 4')
  await sleep(500)
  assert.equal(notes.length, 1, 'only who asked for these')
})

test('opening the show, or beginning the episode, makes it old for that person only', { skip }, async () => {
  assert.deepEqual(await admin('POST', '/api/series/seen', { ids: [show.id] }), [{ season: 1, episode: 4 }])
  assert.deepEqual(await fresh(admin), [])
  assert.deepEqual(await admin('POST', '/api/series/seen', { ids: [show.id] }), [])
  assert.equal((await fresh(kim)).length, 1, 'still new to somebody else')
  const ep = (await kim('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`)).find((e) => e.episode === 4)
  await kim('POST', '/api/progress', {
    itemId: ep.id,
    kind: 'episode',
    position: 20,
    duration: 45,
    updated: Date.now(),
  })
  assert.deepEqual(await fresh(kim), [])
})

test('one found by opening the page is new there, and no phone is told about it twice', { skip }, async () => {
  await stats('/air')
  await admin('GET', `/api/series/${encodeURIComponent(show.id)}/episodes?refresh=1`)
  assert.deepEqual(await admin('POST', '/api/series/seen', { ids: [show.id] }), [{ season: 1, episode: 5 }])
  await readAgain()
  await sleep(2500)
  assert.equal(notes.length, 1, 'they were looking at it')
  assert.deepEqual(await fresh(admin), [])
  assert.deepEqual(await fresh(kim), [{ count: 1, season: 1, episode: 5 }])
})

test('said to be watched, an episode is that for whoever said so, and the next one is offered', { skip }, async () => {
  const eps = (await kim('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`))
    .sort((a, b) => a.season - b.season || a.episode - b.episode)
  const [first, second] = eps
  await kim('POST', '/api/progress/mark', { kind: 'episode', ids: [first.id], watched: true })
  const p = (await kim('POST', '/api/progress/lookup', { ids: [first.id] }))[first.id]
  assert.ok(p.position / p.duration > 0.95, 'seen to its end')
  const next = (await kim('GET', '/api/continue?kinds=episode')).find((c) => c.series?.id === show.id)
  assert.deepEqual([next.next, next.episode.id], [true, second.id])
  assert.deepEqual(await admin('POST', '/api/progress/lookup', { ids: [first.id] }), {}, 'and for nobody else')
  // Not watched after all, the whole season: where anybody stopped is forgotten with it
  await kim('POST', '/api/progress/mark', { kind: 'episode', ids: eps.map((e) => e.id), watched: false })
  assert.deepEqual(await kim('POST', '/api/progress/lookup', { ids: eps.map((e) => e.id) }), {})
  assert.equal((await kim('GET', '/api/continue?kinds=episode')).some((c) => c.series?.id === show.id), false)
})

test('pages are told of episodes when there are others, and not each time somebody looks', { skip }, async () => {
  const signIn = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Admin', password: 'pw',
      userId: (await admin('GET', '/api/status')).users.find((u) => u.name === 'Admin').id }),
  })
  const page = new AbortController()
  const events = await fetch(base + '/api/events', {
    headers: { cookie: signIn.headers.get('set-cookie').split(';')[0] }, signal: page.signal,
  })
  let heard = ''
  void (async () => { for await (const part of events.body) heard += Buffer.from(part) })().catch(() => undefined)
  const told = () => heard.split('\n').filter((l) => l.includes('"changed"') && l.includes('"episodes"')).length
  try {
    await until('the page to be connected', () => heard.includes('hello'))
    const url = `/api/series/${encodeURIComponent(show.id)}/episodes`
    const had = await admin('GET', url)
    // The show's page asks the provider when it is opened, and listens: told of its own question, it never stopped
    assert.deepEqual(await admin('GET', url + '?refresh=1'), had, 'what it answers is what there is')
    await sleep(1000)
    assert.equal(told(), 0)
    await stats('/air')
    assert.equal((await admin('GET', url + '?refresh=1')).length, had.length + 1)
    await until('the page to be told', () => told() === 1, 5000)
  } finally { page.abort() }
})

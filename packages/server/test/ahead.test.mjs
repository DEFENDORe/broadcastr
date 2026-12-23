// Looking into a film while its page is open: only with a stream nobody uses, given up the moment
// somebody needs it or the page is closed, and not done twice when Play is pressed meanwhile. The
// provider here allows one stream, and answers for a film only when it is told to.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9959
const SERVER = 7767
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let provider, server, dir, film, cookie = '', films = [], channel
/** What the provider was asked for, what is open on it now, and whether it answers for films */
const asked = []
const open = new Set()
let answers = true
let waiting = []
const answer = () => { answers = true; for (const go of waiting.splice(0)) go() }
const times = (name) => asked.filter((a) => a === name).length

async function api (method, url, body, signal) {
  const r = await fetch(base + url, {
    method,
    signal,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(50)
  }
}
const named = (name) => films.find((f) => f.name.startsWith(name)).id
const look = (id, signal) => api('POST', '/api/play/ahead', { kind: 'movie', id }, signal)
const inUse = async () => (await api('GET', '/api/now')).sources[0].inUse

/** Sends the film, or the part of it that was asked for */
function send (req, res) {
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  res.writeHead(req.headers.range ? 206 : 200, {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'content-length': film.length - from,
    ...(req.headers.range ? { 'content-range': `bytes ${from}-${film.length - 1}/${film.length}` } : {}),
  })
  res.end(film.subarray(from))
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-ahead-'))
  const file = join(dir, 'film.mp4')
  spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine',
    '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file,
  ])
  film = readFileSync(file)
  const entry = (group, name, url) => `#EXTINF:-1 group-title="${group}",${name}\nhttp://127.0.0.1:${PROVIDER}${url}\n`
  const list = '#EXTM3U\n'
    + entry('News', 'Channel One', '/live/u/p/9.ts')
    + ['First', 'Second', 'Third', 'Fourth'].map((n, i) =>
      entry('Movies', `${n} Film (200${i})`, `/movie/u/p/${i + 1}.mp4`)).join('')
    + entry('Adult', 'Late Film (2005)', '/movie/u/p/5.mp4')
  provider = createServer((req, res) => {
    if (req.url === '/list.m3u') { res.end(list); return }
    const name = req.url.split('/').pop()
    asked.push(name)
    open.add(res)
    res.on('close', () => open.delete(res))
    // (a channel that opens and sends nothing)
    if (name.endsWith('.ts')) { res.writeHead(200, { 'content-type': 'video/mp2t' }); res.flushHeaders(); return }
    if (answers) send(req, res)
    else waiting.push(() => { if (open.has(res)) send(req, res) })
  })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server is up', () => fetch(base + '/api/status').then((r) => r.ok))
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('POST', '/api/sources', {
    name: 'One stream', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`, proxy: 'off', refresh: true,
  })
  films = await until('the films are in', async () => {
    const all = await api('GET', '/api/vod?kind=movie')
    return all.length >= 5 && all
  })
  channel = (await api('GET', '/api/channels'))[0]
})

beforeEach(async () => {
  if (skip) return
  answer()
  await until('nothing is open', async () => !open.size && await inUse() === 0)
})

after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

test('what was found out while the page was open is not asked for again by Play', { skip }, async () => {
  const id = named('First')
  assert.deepEqual(await look(id), { ready: true })
  const before = times('1.mp4')
  assert.ok(before > 0, 'the file was looked into')
  const plan = await api('POST', '/api/play', { kind: 'movie', id })
  assert.equal(times('1.mp4'), before, 'the provider was not asked again')
  assert.equal(plan.media.video.codec, 'h264')
  assert.deepEqual(await look(id), { ready: true }, 'and neither does opening the page again')
  assert.equal(times('1.mp4'), before)
})

test('the page is closed: the connection is too', { skip }, async () => {
  answers = false
  const page = new AbortController()
  const asking = look(named('Second'), page.signal).catch(() => 'closed')
  await until('the provider is asked', () => open.size)
  assert.equal(await inUse(), 1, 'it is counted like any connection')
  assert.equal((await api('GET', '/api/now')).sources[0].full, false, 'but the provider is not called full')
  page.abort()
  assert.equal(await asking, 'closed')
  // The next page is open before ffprobe has ended: it isn't the old one it has to wait for
  const next = new AbortController()
  look(named('Third'), next.signal).catch(() => undefined)
  await until('the next one is looked into', () => times('3.mp4') > 0, 5000)
  next.abort()
  await until('the connection is closed', async () => !open.size && await inUse() === 0, 3000)
})

test('Play pressed meanwhile waits for the same look, and closing the page no longer ends it', { skip }, async () => {
  answers = false
  const page = new AbortController()
  look(named('Second'), page.signal).catch(() => undefined)
  await until('the provider is asked', () => open.size)
  const before = times('2.mp4')
  const playing = api('POST', '/api/play', { kind: 'movie', id: named('Second') })
  await sleep(300)
  page.abort()
  await sleep(300)
  assert.equal(open.size, 1, 'it goes on')
  assert.equal(times('2.mp4'), before, 'and there is no second one')
  answer()
  assert.equal((await playing).media.video.codec, 'h264')
})

test('somebody wants to watch a channel: the stream is theirs', { skip }, async () => {
  answers = false
  const looking = look(named('Third'))
  await until('the provider is asked', () => open.size)
  const ctrl = new AbortController()
  api('POST', '/api/play', { kind: 'live', id: channel.id }, ctrl.signal).catch(() => undefined)
  await until('the channel is opened', () => times('9.ts') === 1, 5000)
  assert.deepEqual(await looking, { ready: false })
  // And with the only stream in use, nothing is looked into
  const before = times('3.mp4')
  assert.deepEqual(await look(named('Third')), { ready: false })
  assert.equal(times('3.mp4'), before)
  ctrl.abort()
  for (const t of (await api('GET', '/api/now')).tuners) await api('POST', `/api/admin/tuners/${t.id}/stop`)
})

test('a page for something this profile may not watch asks the provider for nothing', { skip }, async () => {
  const admin = cookie
  const kid = await api('POST', '/api/users', { name: 'Kid', role: 'user', kids: true })
  cookie = ''
  await api('POST', '/api/login', { userId: kid.id })
  await assert.rejects(look(named('Late')), { status: 403 })
  cookie = ''
  await assert.rejects(look(named('Fourth')), { status: 401 })
  cookie = admin
  assert.equal(times('5.mp4') + times('4.mp4'), 0)
  await assert.rejects(api('POST', '/api/play/ahead', { kind: 'live', id: channel.id }), { status: 400 })
})

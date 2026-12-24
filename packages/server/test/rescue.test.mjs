// Recordings that were missed, or only made in part, are fetched from the provider's catch-up archive
// by themselves. The provider here allows one stream; "News 24 HD" has an archive, "Kids Zone" has none.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9957
const SERVER = 7763
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SEC = 1000

let provider, server, dir, cookie = '', chans = [], news, kids
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 40_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(200)
  }
}
const booked = async (id) => (await api('GET', '/api/schedules')).find((s) => s.id === id)
const status = (id, want, ms) =>
  until(want, async () => { const s = await booked(id); return s?.status === want && s }, ms)
const archived = (id) =>
  until('it to be wanted from the archive', async () => { const s = await booked(id); return s?.archive && s })
const book = async (ch, from, to, title) => {
  const now = Date.now()
  return (await api('POST', '/api/schedules/toggle', {
    kind: 'record',
    channelId: ch.id,
    start: now + from * SEC,
    stop: now + to * SEC,
    title,
  })).schedule
}
const recordings = async (title) => (await api('GET', '/api/recordings')).filter((r) => r.title === title)
async function watch (ch) {
  const plan = await api('POST', '/api/play', { kind: 'live', id: ch.id })
  const ctl = new AbortController()
  const r = await fetch(base + plan.streamUrl, { headers: { cookie }, signal: ctl.signal })
  assert.equal(r.status, 200)
  void (async () => { try { for await (const part of r.body) void part } catch { /* stopped */ } })()
  return async () => { ctl.abort(); await api('DELETE', `/api/tuners/${plan.tuner.id}/viewers/${plan.viewer}`) }
}
const startProvider = async () => {
  provider = spawn(
    process.execPath,
    [
      path('../../../scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--max',
      '1',
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider-rescue'),
    ],
    { stdio: 'ignore' }
  )
  await until('the provider', async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).ok, 300_000)
}
const startServer = async () => {
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    {
      stdio: 'ignore',
      env: { ...process.env, BROADCASTR_SCHEDULER_SECONDS: '1', BROADCASTR_ARCHIVE_QUIET_SECONDS: '1' },
    }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
}
const stop = (p) => new Promise((r) => { p.once('exit', r); p.kill() })

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-rescue-'))
  await Promise.all([startProvider(), startServer()])
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', {
    recordPaddingMinutes: 0,
    tunerLingerSeconds: 0,
    recordingsPreempt: false,
  })
  await api('POST', '/api/sources', {
    name: 'One stream',
    type: 'xtream',
    enabled: true,
    server: `http://127.0.0.1:${PROVIDER}`,
    username: 'demo',
    password: 'demo',
    proxy: 'off',
    refresh: true,
  })
  chans = await until('channels', async () => {
    const c = await api('GET', '/api/channels')
    return c.length >= 4 && c
  })
  news = chans.find((c) => /News 24 HD/.test(c.name))
  kids = chans.find((c) => /Kids Zone/.test(c.name))
})
after(async () => {
  provider?.kill()
  await cleanUp(server, dir)
})

test('missed because the one stream was in use: saved once that is free', { skip }, async () => {
  const leave = await watch(kids)
  const s = await book(news, -100, 8, 'Busy stream')
  const waiting = await archived(s.id)
  assert.equal(waiting.status, 'pending')
  assert.match(waiting.instead, /no stream free/)
  assert.deepEqual(await recordings('Busy stream'), [])
  await leave()
  await status(s.id, 'done')
  const [rec, ...more] = await recordings('Busy stream')
  assert.equal(rec.archive, true)
  assert.equal(more.length, 0)
})

test('only the end was recorded: the whole programme takes its place', { skip }, async () => {
  const s = await book(news, -95, 20, 'Half of it')
  const live = await until('the part', async () => (await recordings('Half of it')).find((r) => r.active))
  const file = join(dir, 'data', 'recordings', live.file)
  assert.ok(existsSync(file))
  const { instead } = await archived(s.id)
  assert.match(instead, /1 of its 2 minutes is missing/)
  await status(s.id, 'done')
  const left = await until('the part to go', async () => {
    const l = await recordings('Half of it')
    return l.length === 1 && l
  })
  assert.equal(left[0].archive, true)
  assert.ok(left[0].duration > 110)
  assert.equal(existsSync(file), false)
})

test('stopped by hand, it is as long as it was meant to be', { skip }, async () => {
  const s = await book(news, -95, 60, 'Enough')
  const live = await until('it to run', async () =>
    (await recordings('Enough')).find((r) => r.active && r.size > 100_000))
  await api('POST', `/api/recordings/${live.id}/stop`)
  const done = await status(s.id, 'done')
  assert.equal(done.archive, undefined)
  assert.equal((await recordings('Enough'))[0].missing, undefined)
})

test('without an archive, what is missing is said and the part is kept', { skip }, async () => {
  const s = await book(kids, -95, 15, 'No archive')
  const done = await status(s.id, 'done')
  assert.match(done.error, /minutes is missing/)
  const [rec] = await recordings('No archive')
  assert.ok(rec.missing >= 90, String(rec.missing))
})

test('two at the same time: the one without an archive is recorded, the other fetched', { skip }, async () => {
  const later = { start: Date.now() + 3600 * SEC, stop: Date.now() + 7200 * SEC }
  const both = [[news, 'Can wait'], [kids, 'Now or never']]
  const [a, b] = await Promise.all(both.map(async ([ch, title]) =>
    (await api('POST', '/api/schedules/toggle', { kind: 'record', channelId: ch.id, ...later, title })).schedule))
  const check = await api('POST', '/api/schedules/check', { channelId: kids.id, ...later, title: 'Now or never' })
  assert.equal(check.catchup, false)
  assert.equal(check.clashes[0].catchup, true)
  assert.equal((await booked(a.id)).catchup, true)
  assert.equal((await booked(b.id)).catchup, false)
  for (const s of [a, b]) await api('DELETE', '/api/schedules/' + encodeURIComponent(s.id))

  const now = Date.now()
  const soon = { start: now + 3 * SEC, stop: now + 30 * SEC }
  const [c, d] = await Promise.all(both.map(async ([ch, title]) =>
    (await api('POST', '/api/schedules/toggle', { kind: 'record', channelId: ch.id, ...soon, title })).schedule))
  await status(d.id, 'active')
  assert.equal((await booked(c.id)).status, 'pending')
  await status(d.id, 'done')
  assert.match((await archived(c.id)).instead, /no stream free/)
  await api('DELETE', '/api/schedules/' + encodeURIComponent(c.id))
})

test('somebody would rather keep watching: the recording is not lost', { skip }, async () => {
  const leave = await watch(kids)
  const s = await book(news, 40, 600, 'Not now')
  const answer = () => api('POST', `/api/schedules/${encodeURIComponent(s.id)}/answer`, { record: false })
  // (only whoever was asked has a say, and that is the one watching, within a minute of the programme)
  assert.deepEqual(await until('to be asked', async () => { const a = await answer(); return a.catchup && a }), {
    catchup: true,
  })
  const wanted = await booked(s.id)
  assert.equal(wanted.status, 'pending')
  assert.match(wanted.instead, /keep watching/)
  await api('DELETE', '/api/schedules/' + encodeURIComponent(s.id))
  await leave()
})

test('the provider was down the whole time: saved when it is back', { skip }, async () => {
  await stop(provider)
  const s = await book(news, -90, 12, 'Provider down')
  await archived(s.id)
  await startProvider()
  await status(s.id, 'done')
  assert.deepEqual((await recordings('Provider down')).map((r) => [r.status, r.archive]), [['done', true]])
})

test('the server was off when it was on: saved when it is back', { skip }, async () => {
  await sleep(1000)
  const s = await book(news, -90, 14, 'Server off')
  await until('it to run', async () => (await recordings('Server off')).some((r) => r.active && r.size > 100_000))
  await stop(server)
  await sleep(s.stop - Date.now() + 500)
  await startServer()
  await archived(s.id)
  await status(s.id, 'done')
  const list = await recordings('Server off')
  assert.deepEqual(list.map((r) => r.archive), [true])
})

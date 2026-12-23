// Notifications on a phone (src/data/notify.ts): only for who asked, only what they asked for, nothing
// in them that gives the server away, and tried again when the service is away. The ntfy server here is made up.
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

const FAKE = 9952
const SERVER = 7753
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const MIN = 60_000

let fake, server, dir, channel, answer = 200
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
    cookie = r.headers.getSetCookie().find((c) => c.startsWith('bcr='))?.split(';')[0]
      ?? (cookie || (r.headers.get('set-cookie')?.split(';')[0] ?? ''))
    const text = await r.text()
    if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
    return text ? JSON.parse(text) : null
  }
}
async function until (what, fn, ms = 25_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(200)
  }
}
const admin = person()
const viewer = person()
const note = (topic, title) => until(title, () => notes.find((n) => n.topic === topic && n.title.includes(title)))

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-notify-'))
  fake = createServer((req, res) => {
    if (req.url === '/list.m3u') {
      res.end(`#EXTM3U\n#EXTINF:-1 tvg-id="one" group-title="TV",One\nhttp://127.0.0.1:${FAKE}/gone.ts\n`)
      return
    }
    if (req.url === '/gone.ts') {
      res.writeHead(404)
      res.end()
      return
    }
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      if (answer === 200) notes.push({ ...JSON.parse(body), at: req.url, how: req.method })
      res.writeHead(answer)
      res.end('{}')
    })
  }).listen(FAKE, '127.0.0.1')
  server = spawn(
    process.execPath,
    [
      fileURLToPath(new URL('../dist/server.mjs', import.meta.url)),
      '--port',
      String(SERVER),
      '--host',
      '127.0.0.1',
      '--data',
      join(dir, 'data'),
    ],
    { stdio: 'ignore', env: { ...process.env, BROADCASTR_QUIET_SECONDS: '4' } }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await admin('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await admin('PATCH', '/api/admin/settings', { notifyServer: `http://127.0.0.1:${FAKE}/`, recordPaddingMinutes: 0 })
  await admin('POST', '/api/users', { name: 'Kim', role: 'user', password: 'pw' })
  const { users } = await admin('GET', '/api/status')
  await viewer('POST', '/api/login', {
    id: users.find((u) => u.name === 'Kim').id,
    userId: users.find((u) => u.name === 'Kim').id,
    name: 'Kim',
    password: 'pw',
  })
  await admin('POST', '/api/sources', {
    name: 'List',
    type: 'm3u',
    enabled: true,
    url: `http://127.0.0.1:${FAKE}/list.m3u`,
    refresh: true,
  })
  channel = (await until('the channel', async () => {
    const c = await admin('GET', '/api/channels')
    return c.length && c
  }))[0]
})
after(async () => {
  fake?.close()
  await cleanUp(server, dir)
})

const remind = (who, title, start) =>
  who('POST', '/api/schedules/toggle', { kind: 'remind', channelId: channel.id, start, stop: start + 30 * MIN, title })

test('off until turned on; then a long topic of its own for each profile', { skip }, async () => {
  assert.equal((await admin('GET', '/api/notify')).topic, undefined)
  await assert.rejects(admin('POST', '/api/notify/test'), (e) => e.status === 400)
  const a = await admin('POST', '/api/notify', {})
  const v = await viewer('POST', '/api/notify', { on: ['reminder', 'server', 'nonsense'] })
  assert.match(a.topic, /^[a-z0-9-]{20,64}$/)
  assert.notEqual(a.topic, v.topic)
  assert.ok(a.on.includes('server'))
  assert.deepEqual(v.on, ['reminder'], 'the server is not a viewer\'s business')
  assert.deepEqual(notes, [], 'nothing was sent by turning it on')
  await admin('POST', '/api/notify/test')
  assert.deepEqual([notes[0].topic, notes[0].at, notes[0].how], [a.topic, '/', 'POST'])
})

test('a reminder goes to who set it, once, five minutes before', { skip }, async () => {
  const { topic } = await viewer('GET', '/api/notify')
  await remind(viewer, 'Leafs @ Bruins', Date.now() + 4 * MIN)
  await remind(viewer, 'Much later', Date.now() + 60 * MIN)
  const n = await note(topic, 'Leafs @ Bruins')
  assert.match(n.message, /^Starts in [34] minutes on One\.$/)
  await sleep(11_000)
  assert.equal(notes.filter((x) => x.title === 'Leafs @ Bruins').length, 1)
  assert.equal(notes.filter((x) => x.title === 'Much later').length, 0)
})

test(
  'a recording that fails says so, with no address in it; tried again when the service is away',
  { skip },
  async () => {
    const { topic } = await admin('GET', '/api/notify')
    const now = Date.now()
    await admin('POST', '/api/schedules/toggle', {
      kind: 'record',
      channelId: channel.id,
      start: now - MIN,
      stop: now + 30 * MIN,
      title: 'The Match',
    })
    // Told while there may still be something to do about it, and once
    await until('word of trouble', () =>
      notes.find((x) => x.topic === topic && x.title === 'Trouble recording The Match'))
    await sleep(6000)
    assert.equal(notes.filter((x) => x.title.startsWith('Trouble')).length, 1)
    answer = 503
    const rec = await until('the recording', async () => (await admin('GET', '/api/recordings')).find((r) => r.active))
    await admin('POST', `/api/recordings/${rec.id}/stop`)
    await until('the failure to be shown', async () => (await admin('GET', '/api/notify')).error)
    answer = 200
    const n = await until(
      'the recording',
      () => notes.find((x) => x.topic === topic && /^(Not|Only).*The Match/.test(x.title)),
      40_000
    )
    assert.doesNotMatch(n.message, /https?:|127\.0\.0\.1/)
    assert.equal((await admin('GET', '/api/notify')).error, undefined)
  }
)

test('a new topic leaves the old one silent; turned off, nothing is sent', { skip }, async () => {
  const old = (await viewer('GET', '/api/notify')).topic
  const { topic, on } = await viewer('POST', '/api/notify', { renew: true })
  assert.notEqual(topic, old)
  assert.deepEqual(on, ['reminder'])
  assert.equal((await viewer('POST', '/api/notify', { on: [] })).topic, undefined)
  const before = notes.length
  await remind(viewer, 'Quiet please', Date.now() + 2 * MIN)
  await sleep(11_000)
  assert.equal(notes.length, before)
  assert.equal(
    (await viewer('POST', '/api/notify', {})).topic,
    topic, 'the phone still listens when it is turned on again'
  )
})

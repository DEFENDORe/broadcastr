// A provider with one stream goes on counting a programme from its archive long after it ended. The next one waits
// for that, in a browser and on an iPhone, and the player is told; it used to be given up on after a quarter of a
// minute.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9981
const SERVER = 7789
/** How long the provider counts a stream that has ended (ms) */
const LINGERS = 18_000
const base = `http://127.0.0.1:${SERVER}`
const root = fileURLToPath(new URL('../../..', import.meta.url))
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let provider, server, dir, cookie = '', chans = []
const heard = []
const listening = new AbortController()

async function api (method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  assert.ok(r.ok, `${method} ${path}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
  }
  assert.fail('timed out: ' + what)
}
const node = (...args) => spawn(process.execPath, args, { stdio: 'ignore' })
const stats = async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).json()
/** What the player `lane` was told about waiting, in order */
const told = (lane) => heard.filter((e) => e.type === 'archive' && e.lane === lane).map((e) => e.waiting)

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-archive-room-'))
  provider = node(
    join(root, 'scripts/fake-provider.mjs'), '--port', String(PROVIDER), '--max', '1', '--logins', '3',
    '--linger', String(LINGERS), '--dir', join(tmpdir(), 'broadcastr-fake-provider-archive-room')
  )
  server = node(
    join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1',
    '--data', join(dir, 'server')
  )
  await until('the server', () => fetch(base + '/api/status').then((r) => r.ok))
  await until('the provider', () => stats(), 300_000)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  // (a provider for each test, so they can wait at the same time)
  for (const n of ['', '2', '3']) {
    await api('POST', '/api/sources', {
      name: 'Slow' + n, type: 'xtream', enabled: true, server: `http://127.0.0.1:${PROVIDER}`,
      username: 'demo' + n, password: n ? 'pass' + n : 'demo', refresh: true,
    })
  }
  const sources = await until('the sources', async () => {
    chans = (await api('GET', '/api/channels')).filter((c) => /News 24 HD/.test(c.name))
    return new Set(chans.map((c) => c.sourceId)).size === 3 && await api('GET', '/api/sources')
  })
  const order = sources.filter((s) => /^Slow/.test(s.name)).sort((a, b) => a.name.localeCompare(b.name))
  chans = order.map((s) => chans.find((c) => c.sourceId === s.id))
  const events = await fetch(base + '/api/events', { headers: { cookie }, signal: listening.signal })
  void (async () => {
    let text = ''
    for await (const piece of events.body.pipeThrough(new TextDecoderStream())) {
      const lines = (text += piece).split('\n')
      text = lines.pop()
      for (const l of lines) if (l.startsWith('data: ')) heard.push(JSON.parse(l.slice(6)))
    }
  })().catch(() => undefined)
})

after(async () => {
  if (skip) return
  listening.abort()
  provider.kill()
  await cleanUp(server, dir)
})

const press = (ch, lane, caps) => {
  const stop = Date.now() - 3600_000
  return api('POST', '/api/play', { kind: 'catchup', id: ch.id, start: stop - 1800_000, stop, lane, caps })
}
/** Reads the beginning of it, and hangs up */
async function some (url) {
  const ctrl = new AbortController()
  const r = await fetch(base + url, { headers: { cookie }, signal: ctrl.signal })
  let got = 0
  if (r.ok) for await (const piece of r.body) if ((got += piece.length) > 50_000) break
  ctrl.abort()
  return { status: r.status, got }
}

test('a provider that goes on counting what ended', { skip, concurrency: true }, async (t) => {
  await Promise.all([
    t.test('a browser: waited for, told, and seldom asked', async () => {
      const [ch] = chans
      const { url } = await press(ch, 'tv')
      assert.equal((await some(url)).status, 200)
      const ended = Date.now()
      const next = await some(url)
      assert.equal(next.status, 200, 'it comes in the end')
      assert.ok(next.got > 50_000)
      const took = Date.now() - ended
      assert.ok(took >= LINGERS - 500 && took < LINGERS + 9000, `as soon as the provider has room: ${took} ms`)
      await until('told that it is over', () => told('tv').length > 1, 3000)
      assert.deepEqual(told('tv'), [true, false])
    }),
    t.test('an iPhone the same', async () => {
      const ch = chans[1]
      const caps = { video: ['h264'], audio: ['aac'], containers: ['mp4'], mse: false, ts: false, hls: true }
      const { url } = await press(ch, 'browser')
      assert.equal((await some(url)).status, 200)
      const plan = await press(ch, 'iphone', caps)
      assert.equal(plan.type, 'hls')
      const r = await fetch(base + plan.url, { headers: { cookie } })
      assert.match(await r.text(), /#EXTINF/)
      await until('told that it is over', () => told('iphone').length > 1, 3000)
      assert.deepEqual(told('iphone'), [true, false])
      await api('POST', '/api/hls/stop', { lane: 'iphone' })
    }),
    t.test('something else picked meanwhile: nothing goes on waiting', async () => {
      const ch = chans[2]
      const { url } = await press(ch, 'left')
      assert.equal((await some(url)).status, 200)
      const waits = some(url)
      await until('it waits', () => told('left').includes(true))
      assert.equal((await api('POST', '/api/hls/stop', { lane: 'left' })).ended, 1)
      assert.notEqual((await waits).status, 200)
      const { sources } = await api('GET', '/api/now')
      assert.equal(sources.find((s) => s.id === ch.sourceId).inUse, 0, 'and the stream is free for others')
    }),
  ])
  const log = readFileSync(join(dir, 'server', 'logs', 'server.log'), 'utf8')
  assert.match(log, /catch-up refused as full \(\d+\)\. It counts 1 of 1; the last stream here ended \d+ s before/)
  const { refused } = await stats()
  assert.ok(refused <= 15, `three were refused ${refused} times in all`)
})

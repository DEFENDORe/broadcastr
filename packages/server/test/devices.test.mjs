// The devices people watch on (src/data/devices.ts): told apart, counted, named, signed out.
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SERVER = 7743
const base = `http://127.0.0.1:${SERVER}`
const XBOX =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0 BroadcastrApp/0.1.9'
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'
let server, dir
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A browser: keeps its cookies, and says what it is */
class Browser {
  constructor (agent) { this.agent = agent; this.jar = new Map() }
  async call (method, path, body) {
    const r = await fetch(base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        'user-agent': this.agent,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); this.jar.set(k, v) }
    return { status: r.status, body: await r.json().catch(() => null) }
  }
}
const devices = async (b) => (await b.call('GET', '/api/devices')).body
const admin = new Browser(MAC), xbox = new Browser(XBOX), phone = new Browser(PHONE)
let kim

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-devices-'))
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dir],
    { stdio: 'ignore' }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break
    await sleep(250)
  }
  await admin.call('POST', '/api/setup', { name: 'Admin' })
  kim = (await admin.call('POST', '/api/users', { name: 'Kim' })).body
})
after(() => cleanUp(server, dir))

test('each is known again, by what it is', async () => {
  for (let i = 0; i < 3; i++) await admin.call('GET', '/api/me')
  await xbox.call('POST', '/api/login', { userId: kim.id })
  await xbox.call('GET', '/api/me')
  await xbox.call('POST', '/api/devices/me', { screen: '1920 × 1080', model: 'Xbox Series S', can: ['AV1'] })
  await phone.call('POST', '/api/login', { userId: kim.id })
  await phone.call('GET', '/api/me')
  const all = await devices(admin)
  assert.equal(all.length, 3, 'three visits of one browser are one device')
  assert.equal(all[0].current, true)
  assert.equal(all[0].name, 'Chrome on Mac')
  const x = all.find((d) => d.kind === 'console')
  assert.deepEqual([x.name, x.app, x.version, x.screen, x.userName], [
    'Xbox Series S', 'Xbox app', '0.1.9', '1920 × 1080', 'Kim',
  ])
  assert.equal(all.find((d) => d.kind === 'phone').name, 'Safari on iPhone')
})

test('what is watched, sent and goes wrong is counted where it happened', async () => {
  const play = {
    id: 'p1',
    kind: 'movie',
    itemId: 'm',
    groupId: 'm',
    title: 'A film',
    started: Date.now() - 1000,
    updated: Date.now(),
    seconds: 600,
  }
  await xbox.call('POST', '/api/plays', { play, final: true })
  await xbox.call('POST', '/api/play/problem', { what: 'stood still', detail: 'at 12', kind: 'movie', id: 'm' })
  const all = await devices(admin)
  const x = all.find((d) => d.kind === 'console'), p = all.find((d) => d.kind === 'phone')
  assert.equal(x.days.at(-1).seconds, 600)
  assert.equal(x.byKind.movie, 600)
  assert.equal(x.recent[0].title, 'A film')
  assert.equal(x.problems, 1)
  assert.match(x.lastProblems[0].what, /stood still/)
  assert.ok(x.days.at(-1).bytes > 200, 'its answers weigh something')
  assert.equal(p.days.at(-1).seconds, 0)
})

test('everybody sees their own, an admin all of them', async () => {
  const hers = await devices(phone)
  assert.equal(hers.length, 2)
  assert.ok(hers.every((d) => d.userName === 'Kim'))
  const mac = (await devices(admin))[0]
  assert.equal((await phone.call('PATCH', `/api/devices/${mac.id}`, { name: 'Mine now' })).status, 404)
  assert.equal((await phone.call('DELETE', `/api/devices/${mac.id}`)).status, 404)
})

test('a name, and signing out', async () => {
  const x = (await devices(admin)).find((d) => d.kind === 'console')
  await admin.call('PATCH', `/api/devices/${x.id}`, { name: 'Living room' })
  assert.equal((await devices(admin)).find((d) => d.id === x.id).name, 'Living room')
  assert.equal(
    (await admin.call('DELETE', `/api/devices/${(await devices(admin))[0].id}`)).status,
    400, 'not the one in use'
  )
  await admin.call('DELETE', `/api/devices/${x.id}`)
  assert.equal((await xbox.call('GET', '/api/me')).status, 401)
  assert.equal((await phone.call('GET', '/api/me')).status, 200)
  assert.equal((await devices(admin)).length, 2)
})

test('the Android TV app is told from the Xbox app and from a browser on Android', async () => {
  const ANDROID_TV =
    'Mozilla/5.0 (Linux; Android 14; Google TV Streamer Build/UTT3.240625.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Safari/537.36 BroadcastrApp/0.1.9'
  const tv = new Browser(ANDROID_TV)
  await tv.call('POST', '/api/login', { userId: kim.id })
  await tv.call('GET', '/api/me')
  const d = (await devices(admin)).find((x) => x.app === 'Android TV app')
  assert.ok(d, 'listed')
  assert.deepEqual([d.kind, d.version], ['tv', '0.1.9'])
  await admin.call('DELETE', `/api/devices/${d.id}`)
})

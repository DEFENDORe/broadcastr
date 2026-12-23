// One device driving another: the phone as the TV's remote (src/data/remotes.ts, core/src/remote.ts).
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SERVER = 7765
const base = `http://127.0.0.1:${SERVER}`
const TV = 'Mozilla/5.0 (Linux; Android 14; TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 BroadcastrApp/0.1.9'
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'
const out = await esbuild.build({
  entryPoints: [join(root, 'packages/core/src/remote.ts')],
  bundle: true,
  format: 'esm',
  write: false,
})
const { readCommand, readItem, readState, positionNow } = await import(
  'data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text)
)

let server, dir
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A browser with the app open: keeps its cookies, and hears the server's events */
class Page {
  constructor (agent, jar = new Map()) {
    this.agent = agent
    this.jar = jar
    this.heard = []
  }
  headers () {
    return {
      'content-type': 'application/json',
      'user-agent': this.agent,
      cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
    }
  }
  async call (method, path, body) {
    const r = await fetch(base + path, {
      method,
      headers: this.headers(),
      body: body ? JSON.stringify(body) : undefined,
    })
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); this.jar.set(k, v) }
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  async signIn (userId, password) {
    await this.call('POST', '/api/login', { userId, password })
    await this.call('GET', '/api/me')
    return this.listen()
  }
  async listen () {
    this.stop = new AbortController()
    const r = await fetch(base + '/api/events', { headers: this.headers(), signal: this.stop.signal })
    void (async () => {
      let text = ''
      for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
        text += part
        for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
          const m = /^data: (.*)$/m.exec(text.slice(0, i))
          if (m) this.heard.push(JSON.parse(m[1]))
        }
      }
    })().catch(() => {})
    this.client = (await this.next('hello')).client
    return this
  }
  leave () { this.stop.abort() }
  say (state) { return this.call('POST', '/api/remotes/me', { client: this.client, state }) }
  remotes () { return this.call('GET', '/api/remotes').then((r) => r.body) }
  commands () { return this.heard.filter((m) => m.type === 'remote').map((m) => m.command) }
  /** The next event of this kind that fits, taking it and what came before off the list */
  async next (type, fits = () => true) {
    for (let i = 0; i < 80; i++) {
      const at = this.heard.findIndex((m) => m.type === type && fits(m))
      if (at >= 0) return this.heard.splice(0, at + 1).at(-1)
      await sleep(50)
    }
    assert.fail(`no "${type}" was heard`)
  }
}
const admin = new Page(MAC), tv = new Page(TV), phone = new Page(PHONE), other = new Page(PHONE)
let kim, lee

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-remotes-'))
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
  await admin.call('GET', '/api/me')
  await admin.listen()
  kim = (await admin.call('POST', '/api/users', { name: 'Kim' })).body
  lee = (await admin.call('POST', '/api/users', { name: 'Lee' })).body
  await phone.signIn(kim.id)
  await other.signIn(lee.id)
})
after(async () => {
  for (const p of [admin, tv, phone, other]) p.stop?.abort()
  await cleanUp(server, dir)
})

test('only what a remote can say gets through', () => {
  assert.deepEqual(readCommand({ do: 'tap', key: 'ok', extra: 1 }), { do: 'tap', key: 'ok' })
  assert.deepEqual(readCommand({ do: 'player', what: 'mute', to: 7 }), { do: 'player', what: 'mute', to: 1 })
  assert.deepEqual(readCommand({ do: 'player', what: 'pause' }), { do: 'player', what: 'pause' })
  assert.deepEqual(readCommand({ do: 'text', text: 'pass ', done: true }), { do: 'text', text: 'pass ', done: true })
  for (const bad of [
    null,
    'tap',
    {},
    { do: 'tap', key: 'F4' },
    { do: 'run', text: 'x' },
    { do: 'text', text: 'x'.repeat(501) },
    { do: 'player', what: 'seek' },
    { do: 'player', what: 'skip', by: NaN },
    { do: 'player', what: 'reload' },
    { do: 'play', item: { kind: 'file', id: '/etc/passwd' } },
    { do: 'play', item: { kind: 'episode', id: 'e' } },
  ]) {
    assert.equal(readCommand(bad), null, JSON.stringify(bad))
  }
  assert.equal(readItem({ kind: 'catchup', id: 'c', start: 5, stop: 4 }), null)
  assert.deepEqual(
    readItem({ kind: 'catchup', id: 'c', start: 5000, stop: 9000, from: 1, title: 'News' }),
    { kind: 'catchup', id: 'c', start: 5000, stop: 9000, from: 5000, title: 'News' }
  )
  assert.equal(readState({ status: 'dancing', volume: -3, title: 'a\nb' }).status, 'idle')
  assert.equal(readState({ title: 'a\nb' }).title, 'a b')
  // Where the pictures of what plays are asked for: another device fetches that, so only such an address of ours
  assert.equal(readState({ stills: '/api/tuners/t1ab/still', stillsFrom: 5 }).stills, '/api/tuners/t1ab/still')
  assert.equal(readState({ stills: '/api/vod/movie/s%3Am%3A16/still' }).stills, '/api/vod/movie/s%3Am%3A16/still')
  // …and of which parts of it there are any, where not of all: a few stretches of seconds, and nothing else
  assert.deepEqual(readState({ stillsOf: [[0, 31.5], [600, 640]] }).stillsOf, [[0, 31.5], [600, 640]])
  assert.deepEqual(readState({ stillsOf: [[5, 2], ['a', 9], [3], 'x', [1, 4, 9]] }).stillsOf, [[1, 4]])
  assert.equal(readState({ stillsOf: 'all' }).stillsOf, undefined)
  assert.equal(readState({ stillsOf: Array.from({ length: 80 }, (_, i) => [i, i + 1]) }).stillsOf.length, 50)
  for (const bad of [
    'http://elsewhere.example/api/x/still',
    '//elsewhere.example/api/x/still',
    '/api/backups/latest',
    '/api/../still',
    '/api/tuners/t1/still?to=x',
    7,
  ]) {
    assert.equal(readState({ stills: bad }).stills, undefined, String(bad))
  }
})

test('where it is by now is worked out in between', () => {
  assert.equal(positionNow({ status: 'playing', position: 60, timeshift: false, to: 100 }, 5000), 65)
  assert.equal(positionNow({ status: 'playing', position: 98, timeshift: false, to: 100 }, 5000), 100)
  assert.equal(positionNow({ status: 'paused', position: 60, timeshift: false, to: 100 }, 5000), 60)
  assert.equal(positionNow({ status: 'playing', position: 1e12, timeshift: true, to: 1e12 }, 5000), 1e12 + 5000)
})

test('the TV turns up on the phone, and what it plays', async () => {
  assert.deepEqual(await phone.remotes(), [])
  await tv.signIn(kim.id)
  const seen = await phone.next('remotes', (m) => m.devices.length === 1)
  assert.deepEqual([seen.devices[0].kind, seen.devices[0].name, seen.devices[0].state], [
    'tv',
    'Android TV app on Android TV',
    null,
  ])
  assert.equal(
    (await tv.say({
      title: 'A film',
      status: 'playing',
      position: 61,
      to: 5400,
      item: { kind: 'movie', id: 'm1' },
    })).body.ok,
    true
  )
  const now = await phone.next('remotes', (m) => m.devices[0]?.state)
  assert.equal(now.devices[0].state.title, 'A film')
  assert.deepEqual(now.devices[0].state.item, { kind: 'movie', id: 'm1' })
  assert.ok(now.devices[0].age < 2000)
  assert.equal((await tv.remotes())[0].kind, 'phone', 'and the other way round')
})

test('what is pressed on the phone arrives at the TV, in order', async () => {
  const id = (await phone.remotes())[0].id
  for (const key of ['up', 'down', 'ok']) {
    assert.equal((await phone.call('POST', `/api/remotes/${id}`, { do: 'tap', key })).status, 200)
  }
  await phone.call('POST', `/api/remotes/${id}`, { do: 'play', item: { kind: 'live', id: 'c1' } })
  const last = await tv.next('remote', (m) => m.command.do === 'play')
  assert.equal(last.by, 'Safari on iPhone')
  assert.deepEqual(last.command.item, { kind: 'live', id: 'c1' })
  assert.equal((await phone.call('POST', `/api/remotes/${id}`, { do: 'tap', key: 'F4' })).status, 400)
  assert.deepEqual(phone.commands(), [], 'and nowhere else')
})

test("nobody drives another profile's devices, not even an admin", async () => {
  const id = (await phone.remotes())[0].id
  for (const who of [other, admin]) {
    assert.deepEqual(await who.remotes(), [])
    assert.equal((await who.call('POST', `/api/remotes/${id}`, { do: 'tap', key: 'ok' })).status, 404)
  }
  // …nor speaks for it
  assert.equal(
    (await other.call('POST', '/api/remotes/me', { client: tv.client, state: { title: 'Not so' } })).body.ok,
    false
  )
  assert.equal(
    (await phone.call('POST', '/api/remotes/me', { client: tv.client, state: { title: 'Not so' } })).body.ok,
    false
  )
  assert.equal((await phone.remotes())[0].state.title, 'A film')
  await sleep(200)
  assert.deepEqual(tv.commands(), [])
  assert.deepEqual(other.heard.filter((m) => m.type === 'remotes'), [])
  assert.equal(
    (await fetch(`${base}/api/remotes/${id}`, { method: 'POST', body: '{"do":"tap","key":"ok"}' })).status,
    401
  )
})

test('watching together: whoever follows a device hears what it shows and when, and nobody else does', async () => {
  const id = (await phone.remotes())[0].id
  const follow = (who, on = true) => who.call('POST', `/api/remotes/${id}/follow`, { client: who.client, on })
  const says = (who, beat, client = who.client) =>
    who.call('POST', '/api/remotes/beat', { client, beat }).then((r) => r.body.followers)
  const beat = { item: { kind: 'live', id: 'c1' }, playing: true, position: 5, timeshift: false, exact: 5.01, at: 1000 }
  // the clock everybody goes by
  assert.ok(Math.abs((await phone.call('GET', '/api/remotes/clock')).body.now - Date.now()) < 2000)
  assert.equal((await fetch(`${base}/api/remotes/clock`)).status, 401)
  // nobody follows yet: what it says goes nowhere
  assert.equal(await says(tv, beat), 0)
  assert.equal((await follow(phone)).body.ok, true)
  assert.equal((await tv.next('followed', (m) => m.by > 0)).by, 1)
  // (what it said last is told at once, so nobody waits for the next)
  assert.deepEqual((await phone.next('beat')).beat, beat)
  assert.equal(await says(tv, { ...beat, position: 6, exact: 6.01, more: 'x' }), 1)
  const heard = await phone.next('beat')
  assert.equal(heard.device, id)
  assert.deepEqual(heard.beat, { ...beat, position: 6, exact: 6.01 })
  // what isn't a beat is dropped, and nobody speaks for another device
  assert.equal(await says(tv, { position: 'somewhere' }), 0)
  assert.equal(await says(phone, beat, tv.client), 0)
  assert.equal(await says(other, beat, tv.client), 0)
  // another profile can't follow it, not even an admin's; another device of the same one can
  assert.equal((await follow(other)).status, 404)
  assert.equal((await follow(admin)).status, 404)
  const pad = new Page(MAC)
  await pad.signIn(kim.id)
  assert.equal((await follow(pad)).body.ok, true)
  assert.equal((await tv.next('followed')).by, 2)
  assert.equal(await says(tv, beat), 2)
  assert.deepEqual((await pad.next('beat', (m) => m.beat.position === 5)).beat, beat)
  assert.deepEqual((await phone.next('beat')).beat, beat)
  // A phone can't be steered: it says where it is, and only the device it follows hears that
  const where = { ...beat, exact: 5.4, stiff: true, joining: true }
  const paces = (who, client = who.client) =>
    who.call('POST', '/api/remotes/pace', { client, beat: where }).then((r) => r.body.ok)
  assert.equal(await paces(phone), true)
  const pace = await tv.next('pace')
  assert.deepEqual(pace.beat, where)
  assert.notEqual(pace.device, id)
  // A device keeps time with one phone, not with two: the second is heard, and told that it isn't the one
  const second = await pad.call('POST', '/api/remotes/pace', { client: pad.client, beat: where })
  assert.deepEqual([second.body.ok, second.body.kept], [true, false])
  await sleep(150)
  assert.deepEqual(tv.heard.filter((m) => m.type === 'pace'), [])
  // (somebody who doesn't follow it has no say in where it should be, nor has anybody in another's name)
  assert.equal(await paces(other), false)
  assert.equal(await paces(other, phone.client), false)
  assert.equal(await paces(tv), false)
  // a device doesn't follow itself, and one that stops is counted out
  assert.equal((await follow(tv)).status, 404)
  await follow(phone, false)
  assert.equal((await tv.next('followed')).by, 1)
  await follow(pad, false)
  assert.equal((await tv.next('followed')).by, 0)
  assert.equal(await says(tv, beat), 0)
  await sleep(150)
  assert.deepEqual(other.heard.filter((m) => m.type === 'beat'), [])
  assert.deepEqual(phone.heard.filter((m) => m.type === 'beat'), [])
  // …and once it has stopped following, neither has the phone
  assert.equal(await paces(phone), false)
  await sleep(150)
  assert.deepEqual(tv.heard.filter((m) => m.type === 'pace'), [])
  pad.leave()
})

test('watching together: the device that leads hears who follows it, and can end it', async () => {
  const id = (await phone.remotes())[0].id
  await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })
  const told = await tv.next('followed', (m) => m.by === 1)
  assert.equal(told.names.length, 1)
  assert.match(told.names[0], /\w/)
  // nobody ends it for another device
  assert.equal((await other.call('POST', '/api/remotes/followers/end', { client: tv.client })).body.ended, 0)
  assert.equal((await tv.call('POST', '/api/remotes/followers/end', { client: tv.client })).body.ended, 1)
  assert.equal((await phone.next('unfollowed')).device, id)
  assert.deepEqual((await tv.next('followed', (m) => m.by === 0)).names, [])
  // (and what it says goes nowhere again)
  const beat = { item: { kind: 'live', id: 'c1' }, playing: true, position: 5, timeshift: false, at: 1000 }
  assert.equal((await tv.call('POST', '/api/remotes/beat', { client: tv.client, beat })).body.followers, 0)
})

test('watching together: a connection that died unnoticed leaves nobody following', async () => {
  const id = (await phone.remotes())[0].id
  const follow = (client, on) => phone.call('POST', `/api/remotes/${id}/follow`, { client, on })
  // The phone's network changed: it has a new connection, and the server still takes the old one for open
  await follow(phone.client, true)
  await tv.next('followed', (m) => m.by === 1)
  const back = await new Page(PHONE, phone.jar).listen()
  await follow(back.client, true)
  await tv.next('followed', (m) => m.by === 2)
  await follow(back.client, false)
  assert.deepEqual((await tv.next('followed', (m) => m.by === 0)).names, [])
  // …and it can stop while it has no connection at all
  await follow(back.client, true)
  await tv.next('followed', (m) => m.by === 1)
  await follow(999_999, false)
  await tv.next('followed', (m) => m.by === 0)
  back.leave()
  // The device that leads connects anew: it is told how things stand, whatever it missed meanwhile
  const again = await new Page(TV, tv.jar).listen()
  assert.equal((await again.next('followed')).by, 0)
  again.leave()
})

const bundled = async () => {
  const file = await esbuild.build({
    entryPoints: [join(root, 'packages/server/src/data/remotes.ts')], bundle: true, write: false, format: 'esm',
    platform: 'node', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/')" },
  })
  return import('data:text/javascript;base64,' + Buffer.from(file.outputFiles[0].text).toString('base64'))
}

test('watching together: who is not heard of any more is counted out', async (t) => {
  const { Remotes } = await bundled()
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const pages = ['tv', 'phone'].map((device, i) => ({ id: i + 1, userId: 'u', device, token: 'x' }))
  const said = []
  const remotes = new Remotes({
    events: { open: () => pages, to: (c, e) => { if (e.type === 'followed') said.push(`${c.device} ${e.by}`) } },
    auth: { signedIn: () => true },
  }, { brief: (id) => ({ name: id, kind: 'tv' }) })
  const still = () => remotes.follow('u', 'phone', 2, 'tv', true)
  still()
  for (let i = 0; i < 12; i++) { t.mock.timers.tick(15_000); still() }
  assert.deepEqual(said, ['tv 1'], 'heard of now and then, it stays, and nobody is told again')
  t.mock.timers.tick(100_000)
  assert.deepEqual(said, ['tv 1', 'tv 0'])
  assert.equal(remotes.leaderOf('phone'), undefined)
  remotes.close()
})

test('of two tabs, the one that plays is driven', async () => {
  const second = await new Page(TV, tv.jar).listen()
  await second.say({ title: '', status: 'idle' })
  const list = await phone.remotes()
  assert.equal(list.length, 1, 'one device still')
  assert.equal(list[0].state.title, 'A film')
  await phone.call('POST', `/api/remotes/${list[0].id}`, { do: 'player', what: 'toggle' })
  assert.equal((await tv.next('remote')).command.what, 'toggle')
  assert.deepEqual(second.commands(), [])
  second.leave()
})

test('a desktop app whose window is closed is not there to be driven, until it is opened again', async () => {
  const id = (await phone.remotes())[0].id
  await tv.say({ title: '', status: 'idle', hidden: true, closed: true })
  await phone.next('remotes', (m) => m.devices.length === 0)
  assert.deepEqual(await phone.remotes(), [])
  assert.equal((await phone.call('POST', `/api/remotes/${id}`, { do: 'tap', key: 'ok' })).status, 404)
  assert.equal((await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })).status, 404)
  assert.equal((await tv.remotes()).length, 1, 'it still sees the others')
  await tv.say({ title: 'A film', status: 'playing', item: { kind: 'movie', id: 'm1' } })
  assert.equal((await phone.next('remotes', (m) => m.devices.length === 1)).devices[0].id, id)
})

test('a sign-in that has ended is not driven any more', async () => {
  const id = (await phone.remotes())[0].id
  // (Kim gets a password on the phone: the TV's sign-in ends, its connection is still there)
  assert.equal((await phone.call('PATCH', '/api/me', { password: 'sesame' })).status, 200)
  assert.equal((await phone.call('GET', '/api/me')).status, 200)
  assert.equal((await tv.call('GET', '/api/me')).status, 401)
  assert.equal((await phone.call('POST', `/api/remotes/${id}`, { do: 'text', text: 'secret' })).status, 404)
  await sleep(150)
  assert.deepEqual(tv.commands(), [])
})

test('it goes from the list when it is closed', async () => {
  tv.leave()
  await tv.signIn(kim.id, 'sesame')
  await phone.next('remotes', (m) => m.devices.length === 1)
  tv.leave()
  await phone.next('remotes', (m) => m.devices.length === 0)
  assert.deepEqual(await phone.remotes(), [])
})

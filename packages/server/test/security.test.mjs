// Who may sign in from where, and what proxied content is allowed to do.
//   npm test   (npm run build first)
//
// "Another device" is simulated with an X-Forwarded-For header: the server treats anything that
// came through a proxy as not being its own computer.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const SERVER = 7741
const PICTURES = 9951
const base = `http://127.0.0.1:${SERVER}`
const REMOTE = { 'x-forwarded-for': '192.168.1.50' }

let server, pictures, dataDir
/** A poster far larger than any card it is shown on */
const poster = spawnSync(
  'ffmpeg',
  [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1600x2400', '-frames:v', '1',
    '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-f', 'image2pipe', 'pipe:1',
  ],
  { maxBuffer: 1 << 27 }
).stdout
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** One request; returns { status, body, cookie }. Never throws on an HTTP error. */
async function call (method, path, body, headers = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  return { status: r.status, body: json, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0], headers: r.headers }
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'bcr-security-'))
  server = spawn(
    process.execPath,
    [
      join(root, 'packages/server/dist/server.mjs'),
      '--port',
      String(SERVER),
      '--host',
      '127.0.0.1',
      '--data',
      join(dataDir, 'server'),
    ],
    { stdio: 'ignore' }
  )
  // A stand-in for a provider's logo host: an SVG with a script in it
  pictures = http.createServer((req, res) => {
    if (req.url === '/poster.jpg') {
      res.writeHead(200, { 'content-type': 'image/jpeg' })
      res.end(poster)
      return
    }
    res.writeHead(200, { 'content-type': 'image/svg+xml' })
    res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  }).listen(PICTURES, '127.0.0.1')
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) return
    await sleep(250)
  }
  throw new Error('server did not start')
})

after(async () => {
  pictures?.close()
  await cleanUp(server, dataDir)
})

let admin, adminCookie

test('setup from another device needs a password; on the server itself it does not', async () => {
  assert.equal((await call('GET', '/api/status')).body.local, true)
  assert.equal((await call('GET', '/api/status', null, REMOTE)).body.local, false)
  const refused = await call('POST', '/api/setup', { name: 'Admin' }, REMOTE)
  assert.equal(refused.status, 400)
  assert.equal(refused.body.code, 'password_required')
  const ok = await call('POST', '/api/setup', { name: 'Admin' })
  assert.equal(ok.status, 200)
  admin = ok.body.user
  adminCookie = ok.cookie
  assert.equal(admin.role, 'admin')
})

test('an admin without a password opens only on the server itself', async () => {
  const remote = await call('POST', '/api/login', { userId: admin.id }, REMOTE)
  assert.equal(remote.status, 403)
  assert.equal(remote.body.code, 'admin_needs_password')
  assert.equal(remote.cookie, '', 'no session is handed out')
  assert.equal((await call('POST', '/api/login', { userId: admin.id })).status, 200)
})

test('a viewer without a password still opens anywhere (pick-your-profile)', async () => {
  const made = await call('POST', '/api/users', { name: 'Guest' }, { cookie: adminCookie })
  assert.equal(made.status, 200)
  const remote = await call('POST', '/api/login', { userId: made.body.id }, REMOTE)
  assert.equal(remote.status, 200)
  // …and a viewer gets no admin pages, nor is told where on the server's disk the libraries are
  for (const path of ['/api/fs', '/api/libraries']) {
    assert.equal((await call('GET', path, null, { cookie: remote.cookie, ...REMOTE })).status, 403, path)
  }
  assert.equal((await call('GET', '/api/libraries', null, { cookie: adminCookie })).status, 200)
})

test('with a password the admin signs in from other devices, and cannot drop it from there', async () => {
  assert.equal((await call('PATCH', '/api/me', { password: 'hunter22' }, { cookie: adminCookie })).status, 200)
  assert.equal((await call('POST', '/api/login', { userId: admin.id, password: 'wrong' }, REMOTE)).status, 401)
  const remote = await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, REMOTE)
  assert.equal(remote.status, 200)
  const drop = await call('PATCH', '/api/me', { password: null }, { cookie: remote.cookie, ...REMOTE })
  assert.equal(drop.status, 400)
  assert.equal(drop.body.code, 'admin_needs_password')
  // Nor as one of the profiles in the settings; somebody else's can go
  const other = await call('PATCH', '/api/users/' + admin.id, { password: null }, { cookie: remote.cookie, ...REMOTE })
  assert.deepEqual([other.status, other.body.code], [400, 'admin_needs_password'])
  const viewer = (await call('POST', '/api/users', { name: 'Lee', password: 'one' }, { cookie: adminCookie })).body
  const gone = await call('PATCH', '/api/users/' + viewer.id, { password: null }, { cookie: remote.cookie, ...REMOTE })
  assert.deepEqual([gone.status, gone.body.hasPassword], [200, false])
  await call('DELETE', '/api/users/' + viewer.id, null, { cookie: adminCookie })
  // still set
  assert.equal((await call('POST', '/api/login', { userId: admin.id }, REMOTE)).status, 401)
})

test('a profile without a password that is made an admin is signed out wherever it was open', async () => {
  const signedIn = async (cookie) => (await call('GET', '/api/me', null, { cookie, ...REMOTE })).status
  const promote = (id) => call('PATCH', '/api/users/' + id, { role: 'admin' }, { cookie: adminCookie })
  const open = (await call('POST', '/api/users', { name: 'Robin' }, { cookie: adminCookie })).body
  const away = (await call('POST', '/api/login', { userId: open.id }, REMOTE)).cookie
  assert.equal(await signedIn(away), 200)
  assert.equal((await promote(open.id)).body.role, 'admin')
  assert.equal(await signedIn(away), 401, 'or it would be an admin without a password on another device')
  assert.equal((await call('POST', '/api/login', { userId: open.id }, REMOTE)).body.code, 'admin_needs_password')
  // One with a password is nobody's to open, and stays
  const shut = (await call('POST', '/api/users', { name: 'Sam', password: 'pw' }, { cookie: adminCookie })).body
  const kept = (await call('POST', '/api/login', { userId: shut.id, password: 'pw' }, REMOTE)).cookie
  assert.equal((await promote(shut.id)).body.role, 'admin')
  assert.equal(await signedIn(kept), 200)
  for (const u of [open, shut]) await call('DELETE', '/api/users/' + u.id, null, { cookie: adminCookie })
  assert.equal(await signedIn(kept), 401, 'gone with its profile')
})

test('a stream link opens streams and nothing else', async () => {
  const { body } = await call('GET', '/api/me', null, { cookie: adminCookie })
  const st = '?st=' + encodeURIComponent(body.streamToken)
  assert.equal((await call('GET', '/api/playlist.m3u' + st)).status, 200, 'what it is for still works')
  for (const path of ['/api/me', '/api/backup', '/api/sources', '/api/users', '/api/admin/settings', '/api/out/info']) {
    assert.equal((await call('GET', path + st)).status, 401, path)
  }
  // Nor what only begins like a stream's address: with nothing after it, that is the list of every film
  for (const path of ['/api/vod', '/api/vod/', '/api/vod//', '/api/recordings/', '/api/vod/discover']) {
    assert.equal((await call('GET', path + st)).status, 401, path)
  }
  // Nor with a letter of it written another way, which is the same address to the server
  assert.equal((await call('GET', '/api/%76od/discover' + st)).status, 401)
  assert.equal((await call('PATCH', '/api/me' + st, { password: 'taken over' })).status, 401)
  assert.equal((await call('POST', '/api/users' + st, { name: 'Intruder', role: 'admin' })).status, 401)
})

test('a new password ends every other sign-in, the stream links made before it and the password for apps', async () => {
  const made = await call('POST', '/api/users', { name: 'Kim', password: 'first one' }, { cookie: adminCookie })
  const login = async (password) => (await call('POST', '/api/login', { userId: made.body.id, password })).cookie
  const [here, lost] = [await login('first one'), await login('first one')]
  const before = (await call('GET', '/api/me', null, { cookie: here })).body.streamToken
  const link = (token) => call('GET', '/api/playlist.m3u?st=' + encodeURIComponent(token))
  assert.equal((await link(before)).status, 200)
  const forApps = async () => (await call('GET', '/api/out/info', null, { cookie: here })).body.xtream
  const app = (x) => call('GET', `/player_api.php?username=${x.username}&password=${x.password}`)
  const inApp = await forApps()
  assert.equal((await app(inApp)).body.user_info?.auth, 1)

  assert.equal((await call('PATCH', '/api/me', { password: 'second one' }, { cookie: here })).status, 200)
  const after = await call('GET', '/api/me', null, { cookie: here })
  assert.equal(after.status, 200, 'the device it was changed on stays signed in')
  assert.equal((await call('GET', '/api/me', null, { cookie: lost })).status, 401, 'the others do not')
  assert.equal((await link(before)).status, 401)
  assert.equal((await link(after.body.streamToken)).status, 200)
  assert.notEqual((await app(inApp)).body?.user_info?.auth, 1, 'an app with the old password is out')
  assert.equal((await app(await forApps())).body.user_info.auth, 1)

  // An admin changing it for someone signs that person out everywhere, and not the admin
  assert.equal(
    (await call('PATCH', '/api/users/' + made.body.id, { password: 'third one' }, { cookie: adminCookie })).status,
    200
  )
  assert.equal((await call('GET', '/api/me', null, { cookie: here })).status, 401)
  assert.equal((await call('GET', '/api/me', null, { cookie: adminCookie })).status, 200)
  // Anything but the password leaves sign-ins alone
  const again = await login('third one')
  await call('PATCH', '/api/me', { name: 'Kim K' }, { cookie: again })
  assert.equal((await call('GET', '/api/me', null, { cookie: again })).status, 200)
})

test('wrong PINs are counted for the profile: signing in again is not five more tries', async () => {
  const asAdmin = { cookie: adminCookie }
  assert.equal((await call('POST', '/api/parental/pin', { pin: '4821' }, asAdmin)).status, 200)
  const made = (await call('POST', '/api/users', { name: 'Noor', password: 'pw' }, asAdmin)).body
  const signIn = async () => (await call('POST', '/api/login', { userId: made.id, password: 'pw' })).cookie
  const guess = async (cookie, pin) => {
    const r = await call('POST', '/api/parental/unlock', { pin }, { cookie })
    return `${r.status} ${r.body.code}`
  }
  try {
    const first = await signIn()
    for (let i = 0; i < 5; i++) assert.equal(await guess(first, '000' + i), '403 bad_pin')
    assert.equal(await guess(first, '0005'), '429 pin_wait')
    const again = await signIn()
    assert.equal(await guess(again, '0006'), '429 pin_wait', 'the sixth try, with a new sign-in')
    assert.equal(await guess(again, '4821'), '429 pin_wait', 'the right one has to wait too')
    // Nobody else waits for it
    assert.equal((await call('POST', '/api/parental/unlock', { pin: '4821' }, asAdmin)).status, 200)
  } finally {
    assert.equal((await call('POST', '/api/parental/pin', { pin: null, current: '4821' }, asAdmin)).status, 200)
    await call('DELETE', '/api/users/' + made.id, null, asAdmin)
  }
})

test('a request from a page that is no site at all is refused like any other site, without a fault', async () => {
  const relock = async (origin) =>
    (await call('POST', '/api/parental/relock', null, { cookie: adminCookie, origin })).status
  for (const origin of ['null', 'not an address', 'http://elsewhere.example']) assert.equal(await relock(origin), 403, origin)
  assert.equal(await relock(base), 200, 'a page of its own')
})

test('proxied pictures and API answers are sandboxed', async () => {
  const img = await fetch(
    `${base}/api/img?u=${encodeURIComponent(`http://127.0.0.1:${PICTURES}/logo.svg`)}`,
    { headers: { cookie: adminCookie } }
  )
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/svg+xml')
  assert.match(img.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff')
  const status = await call('GET', '/api/status')
  assert.match(status.headers.get('content-security-policy') ?? '', /sandbox/)
  // the app's own pages are not
  const page = await fetch(base + '/')
  assert.equal(page.headers.get('content-security-policy'), null)
})

test('a picture asked for smaller is sandboxed like any other, and only comes in a few sizes', async () => {
  const at = (w) =>
    fetch(`${base}/api/img?u=${encodeURIComponent(`http://127.0.0.1:${PICTURES}/poster.jpg`)}&w=${w}`, {
      headers: { cookie: adminCookie },
    })
  const small = await at(320)
  assert.equal(small.status, 200)
  assert.equal(small.headers.get('content-type'), 'image/jpeg')
  assert.match(small.headers.get('content-security-policy') ?? '', /sandbox/)
  const size = (await small.arrayBuffer()).byteLength
  const odd = await at(321)
  assert.equal((await odd.arrayBuffer()).byteLength, poster.length, 'a width not on offer: the picture as it is')
  assert.ok(size < poster.length / 3)
  assert.equal((await fetch(`${base}/api/img?u=x&w=320`)).status, 401)
})

/** A request with any headers at all, Host included (fetch won't send a made-up Host) */
function raw (path, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: SERVER, path, headers }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => {
        let body = null
        try { body = JSON.parse(text) } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

/** One source file, bundled so its exports can be called directly */
async function load (...path) {
  const out = join(mkdtempSync(join(tmpdir(), 'bcr-unit-')), 'unit.mjs')
  buildSync({
    entryPoints: [join(here, '..', 'src', ...path)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}

test('"this computer" means asked for as this computer, with nothing a proxy adds', async () => {
  assert.equal((await raw('/api/status', {})).body.local, true)
  assert.equal((await raw('/api/status', { host: `localhost:${SERVER}` })).body.local, true)
  // A proxy on the same machine that passes the public name on, or marks the request its own way
  assert.equal((await raw('/api/status', { host: 'tv.example.com' })).body.local, false)
  // (a device at home that is only taken for one outside by the name it used is told so; no address goes to one that
  // speaks for others too, and a stranger hears nothing of it)
  assert.deepEqual((await raw('/api/status', { host: 'tv.example.com' })).body.otherName, {})
  assert.equal((await raw('/api/status', { host: 'localhost' })).body.otherName, undefined)
  assert.equal((await raw('/api/status', { host: 'tv.example.com', ...out() })).body.otherName, undefined)
  assert.equal((await raw('/api/status', { 'x-real-ip': '203.0.113.9' })).body.local, false)
  assert.equal((await raw('/api/status', { forwarded: 'for=203.0.113.9' })).body.local, false)
  for (const [header, value] of [
    ['x-forwarded-proto', 'https'], ['x-forwarded-port', '443'], ['x-forwarded-server', 'proxy.example.com'],
    ['cf-connecting-ip', '203.0.113.9'],
  ]) {
    assert.equal((await raw('/api/status', { [header]: value })).body.local, false, header)
  }
  // …and a page elsewhere whose name was pointed at 127.0.0.1 gets no further than any other device
  const login = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: SERVER,
        path: '/api/setup',
        method: 'POST',
        headers: { host: 'rebind.example.com', 'content-type': 'application/json' },
      },
      (res) => { res.resume(); resolve(res.statusCode) }
    )
    req.on('error', reject)
    req.end(JSON.stringify({ name: 'Mallory' }))
  })
  assert.notEqual(login, 200)
})

test("another app's broken cookie does not lock this browser out", async () => {
  // Cookies on localhost are shared between ports; "%" alone is not valid percent-encoding
  const me = await call('GET', '/api/me', null, {
    cookie: `theme=100%; ${(await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' })).cookie}`,
  })
  assert.equal(me.status, 200)
})

test("a provider that can't be reached is not named by its address", async () => {
  const { upstream, PROVIDER } = await load('net', 'fetch.ts')
  const real = globalThis.fetch
  const said = async (cause, opts) => {
    globalThis.fetch = async () => { throw Object.assign(new TypeError('fetch failed'), { cause }) }
    return (await upstream('http://tv.example.com:8080/live/USER/PASS/7.ts', opts).catch((e) => e)).message
  }
  const causes = [
    { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND tv.example.com' },
    { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 203.0.113.7:8080' },
    { code: 'ECONNRESET', message: 'read ECONNRESET' },
    { code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error (attempted address: tv.example.com:8080)' },
    { code: 'EHOSTUNREACH', message: 'connect EHOSTUNREACH 203.0.113.7:8080' },
    {},
  ]
  try {
    for (const cause of causes) {
      // What somebody who plays a channel reads, and what a notification on a phone says
      const text = await said(cause, { who: PROVIDER })
      assert.match(text, /your provider/i, text)
      assert.doesNotMatch(text, /example|203\.0|8080|USER|PASS/, text)
      // An admin who typed an address is told which server it was
      assert.match(await said(cause, {}), /tv\.example\.com/)
    }
  } finally {
    globalThis.fetch = real
  }
})

test('private addresses are recognised however they are written', async () => {
  const { isPrivateIp } = await load('net', 'fetch.ts')
  const inside = [
    '127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', '::', 'fd12::1', 'fe80::1', 'fe90::1',
    'febf::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101', '::ffff:a9fe:a9fe', '::ffff:1',
    '64:ff9b::c0a8:101', '64:ff9b::7f00:1', 'ff02::1',
  ]
  const outside = [
    '93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:5db8:d822', '::ffff:93.184.216.34',
    '64:ff9b::5db8:d822',
  ]
  for (const ip of inside) assert.equal(isPrivateIp(ip), true, ip + ' is on the local network')
  for (const ip of outside) assert.equal(isPrivateIp(ip), false, ip + ' is public')
  // as a URL would hand it over
  assert.equal(isPrivateIp(new URL('http://[::ffff:192.168.1.1]/').hostname.replace(/^\[|\]$/g, '')), true)
})

test('provider addresses and file paths are kept off what is sent to clients', async () => {
  const { toChannel, toMovie, copyRow } = await load('db', 'rows.ts')
  const address = 'http://tv.example.com/live/USER/PASS/7.ts'
  const ch = toChannel({
    id: 'c1',
    source_id: 's',
    name: 'One',
    grp: 'News',
    url: address,
    catchup: JSON.stringify({ type: 'default', days: 3, source: address + '?utc={utc}' }),
  })
  assert.equal(ch.url, address, 'the server can still read it')
  assert.ok(!JSON.stringify(ch).includes('USER'), 'but it is not in the JSON')
  assert.equal(JSON.parse(JSON.stringify(ch)).catchup.days, 3, 'the rest of the catch-up details are')
  // a copy with the guide channel filled in keeps the address (a plain spread would lose it)
  const copy = copyRow(ch, { epgKey: 'g|one' })
  assert.equal(copy.url, address)
  assert.equal(copy.epgKey, 'g|one')
  assert.ok(!JSON.stringify(copy).includes('USER'))
  const movie = toMovie({
    id: 'm1',
    source_id: 's',
    name: 'Film',
    grp: 'Films',
    url: address,
    extra: JSON.stringify({ path: '/media/film.mkv' }),
  })
  assert.equal(JSON.stringify(movie).includes('USER') || JSON.stringify(movie).includes('/media/'), false)
})

test('a playlist cannot point ffmpeg at its special inputs', async () => {
  const { liveUrl, movieUrl } = await load('stream', 'urls.ts')
  const src = { id: 's', type: 'm3u', name: 'List' }
  const ch = (url) => ({ id: 'c', sourceId: 's', name: 'One', group: 'News', url })
  for (const ok of [
    'http://a.example/1.ts', 'https://a.example/1.m3u8', 'rtmp://a.example/live', 'udp://239.0.0.1:1234',
    '/media/own/film.mkv', 'C:\\media\\film.mkv', 'file:///media/film.mkv',
  ]) {
    assert.equal(liveUrl(ch(ok), src), ok)
  }
  for (const bad of [
    'concat:/etc/passwd|/etc/hosts', 'subfile,,start,0,end,100,,:/etc/passwd', 'pipe:0',
    'tcp://192.168.1.1:22', 'data:text/plain;base64,AAAA', 'crypto:/x',
  ]) {
    assert.throws(() => liveUrl(ch(bad), src), /not a stream/, bad)
    assert.throws(
      () => movieUrl({ id: 'm', sourceId: 's', name: 'Film', group: 'Films', url: bad }, src),
      /not a stream/,
      bad
    )
  }
})

// ---------------------------------------------------------------- from outside the home

/** Somebody on the internet, by way of a reverse proxy on the server's own computer (which is trusted) */
const out = (n = 9) => ({ 'x-forwarded-for': `203.0.113.${n}` })
/** Every cookie an answer set, as a Cookie header */
const cookiesOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
const asAdmin = () => ({ cookie: adminCookie })

test('outside the home, profiles are not listed to a new browser, and a name is typed with its password', async () => {
  const made = (await call('POST', '/api/users', { name: 'Dana', password: 'right one' }, asAdmin())).body
  try {
    assert.equal((await call('GET', '/api/status', null, REMOTE)).body.users.length > 1, true, 'at home they are')
    const status = (await call('GET', '/api/status', null, out())).body
    assert.deepEqual([status.users, status.byName, status.outside], [[], true, true])
    // A wrong name and a wrong password are told apart by nothing
    const noSuch = await call('POST', '/api/login', { name: 'Nobody', password: 'right one' }, out())
    const wrong = await call('POST', '/api/login', { name: 'Dana', password: 'wrong one' }, out())
    assert.deepEqual([noSuch.status, noSuch.body], [wrong.status, wrong.body])
    assert.deepEqual([wrong.status, wrong.body.error], [401, 'Wrong name or password.'])
    const none = await call('POST', '/api/login', { name: 'Dana' }, out())
    assert.equal(none.status, 401)
    const ok = await call('POST', '/api/login', { name: 'dana', password: 'right one' }, out())
    assert.equal(ok.status, 200)
    // The browser it was done in is known from then on, also signed out: it picks from the profiles again
    const me = await call('GET', '/api/me', null, { cookie: ok.cookie, ...out() })
    const device = cookiesOf(me).split('; ').find((c) => c.startsWith('bcr_device='))
    assert.ok(device)
    const known = (await call('GET', '/api/status', null, { cookie: device, ...out() })).body
    assert.deepEqual([known.byName, known.users.some((u) => u.name === 'Dana')], [false, true])
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('a profile without a password only opens at home', async () => {
  const made = (await call('POST', '/api/users', { name: 'Open' }, asAdmin())).body
  const shut = (await call('POST', '/api/users', { name: 'Shut', password: 'pw' }, asAdmin())).body
  try {
    assert.equal((await call('POST', '/api/login', { userId: made.id }, REMOTE)).status, 200)
    const byId = await call('POST', '/api/login', { userId: made.id }, out())
    assert.deepEqual([byId.status, byId.body.code, byId.cookie], [403, 'needs_password', ''])
    // Signed in at home, the device leaves: its sign-in and its stream links are worth nothing out there
    const atHome = await call('POST', '/api/login', { userId: made.id }, REMOTE)
    const token = (await call('GET', '/api/me', null, { cookie: atHome.cookie, ...REMOTE })).body.streamToken
    assert.equal((await call('GET', '/api/me', null, { cookie: atHome.cookie, ...out() })).status, 401)
    assert.equal((await call('GET', `/api/playlist.m3u?st=${token}`, null, out())).status, 401)
    assert.equal((await call('GET', '/api/me', null, { cookie: atHome.cookie, ...REMOTE })).status, 200, 'home again')
    // …and by name nobody learns that it has none
    const byName = await call('POST', '/api/login', { name: 'Open', password: 'anything' }, out())
    assert.deepEqual([byName.status, byName.body.error], [401, 'Wrong name or password.'])
    // Nor can a password be taken away from out there
    const away = await call('POST', '/api/login', { userId: shut.id, password: 'pw' }, out())
    const drop = await call('PATCH', '/api/me', { password: null }, { cookie: away.cookie, ...out() })
    assert.deepEqual([drop.status, drop.body.code], [400, 'needs_password'])
  } finally {
    for (const u of [made, shut]) await call('DELETE', '/api/users/' + u.id, null, asAdmin())
  }
})

test('many addresses guessing at one profile close it to new browsers outside, and to nobody else', async () => {
  const made = (await call('POST', '/api/users', { name: 'Guessed', password: 'the right one' }, asAdmin())).body
  try {
    const first = await call('POST', '/api/login', { userId: made.id, password: 'the right one' }, out(200))
    const me = await call('GET', '/api/me', null, { cookie: first.cookie, ...out(200) })
    const device = cookiesOf(me).split('; ').find((c) => c.startsWith('bcr_device='))
    // (each from an address of its own, so none of them has to wait by itself)
    for (let i = 0; i < 30; i++) {
      const r = await call('POST', '/api/login', { userId: made.id, password: 'guess ' + i }, out(10 + i))
      assert.equal(r.status, 401)
    }
    const right = { userId: made.id, password: 'the right one' }
    assert.equal((await call('POST', '/api/login', right, out(100))).status, 429, 'a new browser out there waits')
    assert.equal((await call('POST', '/api/login', right, { cookie: device, ...out(101) })).status, 200, 'its owner')
    assert.equal((await call('POST', '/api/login', right, REMOTE)).status, 200, 'and anybody at home')
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test("an admin outside the home can't reach into the server's computer, unless that was allowed at home", async () => {
  const away = await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, out())
  const there = { cookie: away.cookie, ...out() }
  const refused = async (method, path, body) => {
    const r = await call(method, path, body, there)
    return `${r.status} ${r.body?.code}`
  }
  assert.equal(await refused('GET', '/api/fs'), '403 home_only')
  assert.equal(await refused('POST', '/api/libraries', { name: 'Mine', path: '/' }), '403 home_only')
  assert.equal(await refused('POST', '/api/admin/backups/restore', { name: 'x' }), '403 home_only')
  for (const patch of [
    { ffmpegPath: '/tmp/anything' }, { recordingsDir: '/tmp' }, { trustedProxies: '203.0.113.9' },
    { adminOutside: true }, { allowLan: false }, { allowRemote: true }, { notifyServer: 'http://192.168.1.1' },
  ]) {
    assert.equal(await refused('PATCH', '/api/admin/settings', patch), '403 home_only', JSON.stringify(patch))
  }
  // Nor by the backup file, which has the same settings in it: and nothing else of it is put back either
  assert.equal(
    await refused('POST', '/api/restore', { user: { prefs: { lang: 'nl' } }, serverSettings: { adminOutside: true } }),
    '403 home_only'
  )
  assert.notEqual((await call('GET', '/api/me', null, there)).body.prefs.lang, 'nl')
  // …nor is a file on the server's disk read as a playlist or a guide
  const onDisk = { type: 'm3u', name: 'Mine', enabled: false, url: '/etc/hosts' }
  assert.equal(await refused('POST', '/api/sources', onDisk), '403 home_only')
  assert.equal(await refused('POST', '/api/sources', { ...onDisk, url: 'http://a.example/', epgUrl: '/etc/hosts' }), '403 home_only')
  assert.equal(await refused('POST', '/api/epg', { name: 'Mine', url: '/etc/hosts' }), '403 home_only')
  assert.equal(await refused('POST', '/api/restore', { sources: [onDisk] }), '403 home_only')
  assert.equal(await refused('POST', '/api/restore', { epg: [{ id: 'x', url: 'file:///etc/hosts' }] }), '403 home_only')
  // Everything else is theirs to change, and sending a setting as it is changes nothing
  assert.equal((await call('PATCH', '/api/admin/settings', { guideDays: 8, ffmpegPath: '' }, there)).status, 200)
  // Allowed at home, it works from out there
  assert.equal((await call('PATCH', '/api/admin/settings', { adminOutside: true }, asAdmin())).status, 200)
  try {
    assert.equal((await call('GET', '/api/fs', null, there)).status, 200)
  } finally {
    await call('PATCH', '/api/admin/settings', { adminOutside: false }, asAdmin())
  }
})

test('other apps only use the server from outside when an admin said so; the tuner never', async () => {
  const info = (await call('GET', '/api/out/info', null, asAdmin())).body
  const st = encodeURIComponent((await call('GET', '/api/me', null, asAdmin())).body.streamToken)
  const login = `/player_api.php?username=${info.xtream.username}&password=${info.xtream.password}`
  const ask = async (path, from) => {
    const r = await call('GET', path, null, from)
    return r.body?.user_info ? `auth ${r.body.user_info.auth}` : r.status
  }
  assert.equal(await ask(login, REMOTE), 'auth 1')
  assert.equal(await ask(login, out()), 'auth 0')
  assert.equal(await ask(`/get.php?username=${info.xtream.username}&password=${info.xtream.password}`, out()), 403)
  assert.equal(await ask('/api/playlist.m3u?st=' + st, out()), 403)
  assert.equal(await ask('/api/playlist.m3u?st=' + st, REMOTE), 200)
  assert.equal(await ask('/hdhr/discover.json', out()), 403)
  // What such a playlist has in it, saved long ago, is no way round that; a signed-in browser is no other app
  for (const path of [
    '/api/live/none', '/api/vod/movie/none/file', '/api/recordings/none/file', '/api/recordings/none/%66ile',
  ]) {
    assert.equal(await ask(`${path}?st=${st}`, out()), 403, path)
    assert.equal(await ask(`${path}?st=${st}`, REMOTE), 404, path)
    assert.equal(await ask(`${path}?st=${st}`, { ...asAdmin(), ...out() }), 404, path)
  }
  // The links a page is given are the ones that work: asked from outside, those for apps are the home's
  const links = async () => (await call('GET', '/api/out/info', null, { ...asAdmin(), ...out() })).body
  const away = await links()
  if (away.lan[0]) {
    assert.deepEqual([away.xtream.server, away.hdhr.address], [away.lan[0], away.lan[0] + '/hdhr'])
    assert.ok(away.m3u.startsWith(away.lan[0] + '/get.php') && away.xmltv.startsWith(away.lan[0] + '/xmltv.php'))
  }
  assert.equal(info.xtream.server, info.server, 'at home they are the address the page was asked at')
  await call('PATCH', '/api/admin/settings', { outOutside: true }, asAdmin())
  try {
    const allowed = await links()
    assert.equal(allowed.xtream.server, allowed.server)
    if (allowed.lan[0]) assert.equal(allowed.hdhr.address, allowed.lan[0] + '/hdhr', 'the tuner is for home')
    assert.equal(await ask(login, out()), 'auth 1')
    assert.equal(await ask('/api/playlist.m3u?st=' + st, out()), 200)
    assert.equal(await ask('/hdhr/discover.json', out()), 403, 'a tuner has no sign-in')
  } finally {
    await call('PATCH', '/api/admin/settings', { outOutside: false }, asAdmin())
  }
})

test('somebody outside cannot have the server fetch pictures from the home network', async () => {
  const away = await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, out())
  const picture = (name) => '/api/img?u=' + encodeURIComponent(`http://127.0.0.1:${PICTURES}/poster.jpg?${name}`)
  const outside = await call('GET', picture('from-outside'), null, { cookie: away.cookie, ...out() })
  assert.equal(outside.status, 403)
  assert.match(outside.body.error, /private network/i)
  assert.equal((await fetch(base + picture('from-home'), { headers: asAdmin() })).status, 200)
})

test('somebody who is not signed in sends a sign-in and nothing bigger', async () => {
  const big = await call('POST', '/api/login', { userId: 'x', password: 'p'.repeat(300 * 1024) }, out(77))
  assert.equal(big.status, 413)
})

test('sign-ins are noted for an admin: who, from where and how it went, and never what was typed', async () => {
  const made = (await call('POST', '/api/users', { name: 'Noted', password: 'the right one' }, asAdmin())).body
  const from = out(77)
  const agent = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0' }
  try {
    for (let i = 0; i < 3; i++) await call('POST', '/api/login', { name: 'Noted', password: 'guess ' + i }, { ...from, ...agent })
    await call('POST', '/api/login', { name: 'Somebody Typed', password: 'a secret typed' }, from)
    assert.equal((await call('POST', '/api/login', { name: 'Noted', password: 'the right one' }, { ...from, ...agent })).status, 200)
    const user = await call('POST', '/api/login', { userId: made.id, password: 'the right one' }, REMOTE)
    assert.equal((await call('GET', '/api/admin/sign-ins', null, { cookie: user.cookie })).status, 403, 'admins only')
    const list = (await call('GET', '/api/admin/sign-ins', null, asAdmin())).body
    const mine = list.filter((x) => x.ip === '203.0.113.77')
    // The latest first; three wrong passwords are one line
    assert.deepEqual(mine.map((x) => [x.ok, x.why, x.profile, x.times, x.outside, x.known]), [
      [true, undefined, 'Noted', 1, true, false],
      [false, 'wrong', undefined, 1, true, false],
      [false, 'wrong', 'Noted', 3, true, false],
    ])
    assert.equal(mine[0].agent, 'Firefox on Mac')
    const home = list.find((x) => x.ip === '192.168.1.50' && x.profile === 'Noted')
    assert.deepEqual([home.ok, home.outside], [true, false])
    assert.doesNotMatch(JSON.stringify(list), /Somebody Typed|a secret typed|guess 1|the right one/)
    // The device it was done from says that it is outside
    const away = await call('POST', '/api/login', { name: 'Noted', password: 'the right one' }, from)
    await call('GET', '/api/me', null, { cookie: away.cookie, ...from })
    const devices = (await call('GET', '/api/devices', null, asAdmin())).body
    const device = devices.find((d) => d.ip === '203.0.113.77')
    assert.equal(device.outside, true)
    assert.ok(Date.now() - device.outsideAt < 60_000)
    assert.equal(devices.some((d) => d.ip === '192.168.1.50' && d.outside), false)
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('who is asking: a header is believed from a trusted proxy and from nobody else', async () => {
  const { whoAsks, setTrustedProxies, setOwnDomain, unknownProxy, countedAs, netsOf } = await load('http', 'whoAsks.ts')
  const from = (peer, headers = {}, encrypted = false) =>
    whoAsks({ headers, socket: { remoteAddress: peer, encrypted } })
  // No proxy: the address is the device's
  const nobody = { homeIp: false, proxied: false, secure: false }
  assert.deepEqual(from('::ffff:192.168.1.20'), { ip: '192.168.1.20', outside: false, ...nobody })
  assert.equal(from('100.90.1.2').outside, false, 'a VPN is home')
  assert.deepEqual([from('203.0.113.9').outside, from('2001:db8::9').outside], [true, true])
  assert.equal(from('203.0.113.9', {}, true).secure, true)
  // Our own https is the door for outside, whoever comes in by it and whoever came before: in a container one
  // address stands for the whole internet. That it is a home's is only kept to be shown
  for (const ip of ['203.0.113.9', '172.17.0.1', '192.168.1.20']) {
    const { outside, homeIp } = from(ip, {}, true)
    assert.deepEqual([outside, homeIp], [true, ip !== '203.0.113.9'], ip)
  }
  // At home the server is asked for by an address or a name of the home's. Another name is a proxy that says
  // nothing of itself, or a page elsewhere whose name was pointed here
  const by = (host, peer = '192.168.1.20') => from(peer, { host }).outside
  for (const host of [
    '192.168.1.10:7700', '[fd00::10]:7700', '[::1]', 'localhost:7700', 'broadcastr:7700', 'NAS.local', 'nas.lan:7700',
    'nas.home.arpa', 'nas.tail1234.ts.net', 'nas.fritz.box', 'nas.local.', 'nas.localnet', 'nas.speedport.ip',
    undefined, '',
  ]) assert.equal(by(host), false, String(host))
  for (const host of [
    'tv.example.org', 'tv.example.org:7700', 'evil.example:7700', '192.168.1.10.evil.example', 'local.evil.example',
    'xlan.example', '1.2.3', 'speedport.ip.example', 'xspeedport.ip',
  ]) assert.equal(by(host), true, host)
  assert.equal(by('tv.example.org', '127.0.0.1'), true, 'nginx on this computer that adds no headers')
  assert.equal(from('192.168.1.20', { host: 'tv.example.org' }).homeIp, true)
  setOwnDomain('TV.Example.org ')
  assert.equal(by('tv.example.org:7700'), false, "the admin's own domain, at home")
  assert.equal(from('192.168.1.20', { host: 'tv.example.org' }, true).outside, true, 'but not by the door for outside')
  setOwnDomain('')
  // A proxy on the server's own computer: the last address that isn't a proxy of ours, whatever is before it
  const xff = (v, more = {}) => ({ 'x-forwarded-for': v, ...more })
  assert.equal(from('127.0.0.1', xff('203.0.113.9')).ip, '203.0.113.9')
  const forged = from('127.0.0.1', xff('192.168.1.9, 203.0.113.9'))
  assert.deepEqual([forged.ip, forged.outside], ['203.0.113.9', true], 'what the device wrote itself counts for nothing')
  assert.equal(from('::1', xff('192.168.1.9')).outside, false)
  assert.equal(from('127.0.0.1', xff('[2001:db8::9]:4431')).ip, '2001:db8::9')
  assert.equal(from('127.0.0.1', xff('203.0.113.9:5555')).ip, '203.0.113.9')
  assert.equal(from('127.0.0.1', xff('203.0.113.9', { 'x-forwarded-proto': 'https' })).secure, true)
  // What can't be read is the worst case, never home
  assert.equal(from('127.0.0.1', xff('unknown')).outside, true)
  assert.equal(from('127.0.0.1', { via: '1.1 proxy' }).outside, true)
  assert.equal(from('127.0.0.1', { 'x-real-ip': '192.168.1.9' }).outside, false)
  // A proxy that only sets a header of its own passes on what the device wrote in the other
  const nginx = from('127.0.0.1', xff('192.168.1.5', { 'x-real-ip': '203.0.113.77' }))
  assert.deepEqual([nginx.ip, nginx.outside], ['203.0.113.77', true])
  assert.equal(from('127.0.0.1', xff('192.168.1.5', { 'cf-connecting-ip': '203.0.113.77' })).outside, true)
  assert.equal(from('127.0.0.1', xff('192.168.1.5', { 'x-real-ip': 'nonsense' })).outside, true)
  assert.equal(from('127.0.0.1', xff('192.168.1.5', { 'x-real-ip': '192.168.1.5' })).outside, false)
  // (and never the other way round, nor may it hide which address is counted)
  assert.equal(from('127.0.0.1', xff('203.0.113.9', { 'x-real-ip': '192.168.1.5' })).outside, true)
  assert.equal(from('127.0.0.1', xff('203.0.113.9', { 'x-real-ip': '198.51.100.1' })).ip, '203.0.113.9')
  // Somebody else's headers say nothing: a device at home can't be vouched for by itself, a stranger even less
  assert.equal(unknownProxy(), undefined)
  const lan = from('192.168.1.5', xff('192.168.1.9', { 'x-forwarded-proto': 'https' }))
  assert.deepEqual(lan, { ip: '192.168.1.5', outside: true, homeIp: false, proxied: true, secure: false })
  assert.equal(unknownProxy(), '192.168.1.5', 'the settings page says which proxy to vouch for')
  assert.equal(from('198.51.100.7', xff('192.168.1.9')).outside, true)
  // Vouched for, it is believed; a chain of them is walked back to the device
  setTrustedProxies('192.168.1.5, 172.18.0.0/16, nonsense')
  assert.deepEqual(netsOf('192.168.1.5, 172.18.0.0/16, nonsense, 10.0.0.1/40').bad, ['nonsense', '10.0.0.1/40'])
  assert.deepEqual(
    from('192.168.1.5', xff('192.168.1.9')),
    { ip: '192.168.1.9', outside: false, homeIp: false, proxied: true, secure: false }
  )
  assert.equal(from('172.18.0.3', xff('203.0.113.9, 192.168.1.5')).ip, '203.0.113.9')
  // One that ends on a proxy (a container's gateway, a tunnel) says nothing of who it is: then the name has to
  const gate = (host, more) => from('172.18.0.3', xff('172.18.0.1', { host, ...more })).outside
  assert.deepEqual([gate('tv.example.org'), gate('nas.local'), gate('192.168.1.10:7700')], [true, false, false])
  assert.equal(gate('broadcastr:7700', { 'x-forwarded-host': 'tv.example.org' }), true)
  assert.equal(from('127.0.0.1', xff('127.0.0.1', { host: 'tv.example.org' })).outside, true)
  assert.equal(from('192.168.1.6', xff('192.168.1.9')).outside, true, 'its neighbour is not')
  setTrustedProxies('')
  // Wrong passwords: an IPv6 network is one address
  assert.equal(countedAs('2001:db8:1:2:aaaa::1'), countedAs('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee'))
  assert.notEqual(countedAs('2001:db8:1:2::1'), countedAs('2001:db8:1:3::1'))
  assert.equal(countedAs('2001:db8::1'), '2001:db8:0:0::/64')
  assert.equal(countedAs('203.0.113.9'), '203.0.113.9')
})

test('guesses sent at the same moment are counted like any others', async () => {
  const made = (await call('POST', '/api/users', { name: 'Burst', password: 'number 39' }, asAdmin())).body
  try {
    // Each is one byte short of a whole request, and then they are all finished at once
    const guesses = Array.from({ length: 40 }, (_, i) => new Promise((resolve, reject) => {
      const body = JSON.stringify({ name: 'Burst', password: 'number ' + i })
      const req = http.request({
        host: '127.0.0.1', port: SERVER, path: '/api/login', method: 'POST', agent: false,
        headers: { ...out(150), 'content-type': 'application/json', 'content-length': body.length },
      }, (res) => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.write(body.slice(0, -1))
      setTimeout(() => req.end(body.slice(-1)), 500)
    }))
    const answers = await Promise.all(guesses)
    assert.ok(answers.filter((x) => x !== 429).length <= 10, answers.join(' '))
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('a name nobody has closes to strangers just as a profile does', async () => {
  const made = (await call('POST', '/api/users', { name: 'Real', password: 'right' }, asAdmin())).body
  try {
    const answers = {}
    for (const name of ['Real', 'Unreal']) {
      for (let i = 0; i < 30; i++) {
        await call('POST', '/api/login', { name, password: 'x' }, { 'x-forwarded-for': `198.51.100.${i}` })
          .then((r) => assert.ok(r.status === 401 || r.status === 429))
      }
      // (sixty tries from thirty addresses: none of them has to wait by itself)
      const r = await call('POST', '/api/login', { name, password: 'x' }, { 'x-forwarded-for': '198.51.100.200' })
      answers[name] = [r.status, r.body]
    }
    assert.deepEqual(answers.Real, answers.Unreal)
    assert.equal(answers.Real[0], 429)
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('wrong passwords: strangers keep out nobody who belongs here, whatever address they share', async () => {
  const { Tries } = await load('http', 'tries.ts')
  const tries = new Tries()
  const profile = { id: 'p', name: 'Kim' }
  const stranger = { ip: '172.17.0.1', outside: true }
  const home = { ip: '172.17.0.1', outside: false }
  const known = { ...stranger, device: 'a' }
  for (let i = 0; i < 10; i++) { assert.equal(tries.waits(stranger), false); tries.begin(stranger, profile) }
  assert.deepEqual([stranger, home, known].map((x) => tries.waits(x)), [true, false, false])
  // Thirty at one profile, from anywhere: closed to strangers, and to them alone
  for (let i = 0; i < 20; i++) tries.begin({ ip: '203.0.113.' + i, outside: true }, profile)
  assert.deepEqual([stranger, home, known].map((x) => tries.closed(x, profile)), [true, false, false])
  // One that was right was no guess
  const other = { ip: '203.0.113.77', outside: true }
  for (let i = 0; i < 50; i++) tries.begin(other, { id: 'q', name: 'Lee' })()
  assert.deepEqual([tries.waits(other), tries.closed(other, { id: 'q', name: 'Lee' })], [false, false])
  // A known browser has ten as well, and a new one for every try gives nobody more than thirty
  for (let i = 0; i < 10; i++) tries.begin(known, profile)
  assert.equal(tries.waits(known), true)
  let more = 0
  while (!tries.waits({ ...stranger, device: 'n' + more })) tries.begin({ ...stranger, device: 'n' + more++ }, profile)
  assert.equal(more, 20)
  // An app that goes on asking with an old password keeps nobody from signing in there, nor the other way round
  for (let i = 0; i < 10; i++) tries.appFailed('192.168.1.9')
  assert.deepEqual([tries.appWaits('192.168.1.9'), tries.waits({ ip: '192.168.1.9', outside: false })], [true, false])
})

test('a new password is only set by somebody who knows the old one', async () => {
  const made = (await call('POST', '/api/users', { name: 'Owner', password: 'the old one' }, asAdmin())).body
  try {
    const { cookie } = await call('POST', '/api/login', { userId: made.id, password: 'the old one' }, REMOTE)
    const set = async (body) => {
      const r = await call('PATCH', '/api/me', body, { cookie, ...REMOTE })
      return `${r.status} ${r.body.code}`
    }
    assert.equal(await set({ password: 'stolen' }), '403 current_password')
    assert.equal(await set({ password: 'stolen', current: 'a guess' }), '403 current_password')
    assert.equal(await set({ name: 'Owner still' }), '200 undefined')
    assert.equal(await set({ password: 'the new one', current: 'the old one' }), '200 undefined')
    assert.equal((await call('POST', '/api/login', { userId: made.id, password: 'the new one' }, REMOTE)).status, 200)
    // An admin's own, by way of the profiles; somebody else's an admin may set
    const boss = { cookie: (await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, REMOTE)).cookie, ...REMOTE }
    const own = await call('PATCH', '/api/users/' + admin.id, { password: 'stolen' }, boss)
    assert.deepEqual([own.status, own.body.code], [403, 'current_password'])
    assert.equal((await call('PATCH', '/api/users/' + made.id, { password: 'forgotten' }, boss)).status, 200)
  } finally {
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('failed sign-ins only push out other failed ones, and an IPv6 network is one line', async () => {
  const { SignIns } = await load('data', 'signIns.ts')
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE users (id TEXT, name TEXT, color TEXT);
    CREATE TABLE sign_ins (id INTEGER PRIMARY KEY, at INTEGER, last INTEGER, times INTEGER, user_id TEXT, ok INTEGER,
      why TEXT, ip TEXT, outside INTEGER, agent TEXT, known INTEGER, home_ip INTEGER)`)
  const signIns = new SignIns({
    db: {
      get: (sql, ...x) => db.prepare(sql).get(...x),
      all: (sql, ...x) => db.prepare(sql).all(...x),
      run: (sql, ...x) => db.prepare(sql).run(...x),
    },
    changed: () => {}, log: (_level, text) => { throw new Error(text) },
  }, () => 'Firefox on Mac')
  const ctx = (ip, homeIp = false) => ({ ip, outside: true, homeIp, req: { headers: {} } })
  signIns.note(ctx('192.168.1.1', true), { userId: 'x' })
  for (let i = 0; i < 1200; i++) signIns.note(ctx(`203.0.${i >> 8}.${i & 255}`), { why: 'wrong' })
  for (let i = 0; i < 60; i++) signIns.note(ctx('2001:db8:1:1::' + i.toString(16)), { why: 'wrong' })
  const list = signIns.list()
  assert.ok(list.length >= 1000 && list.length < 1060, String(list.length))
  assert.deepEqual(list.filter((x) => x.ok).map((x) => [x.ip, x.homeIp]), [['192.168.1.1', true]])
  assert.deepEqual(list.filter((x) => x.ip.includes(':')).map((x) => [x.ip, x.times]), [['2001:db8:1:1::/64', 60]])
  db.close()
})

test('each kind of device that signs in has a line, and what one calls itself fills no table', async () => {
  const { SignIns, SEVERAL } = await load('data', 'signIns.ts')
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE users (id TEXT, name TEXT, color TEXT);
    CREATE TABLE sign_ins (id INTEGER PRIMARY KEY, at INTEGER, last INTEGER, times INTEGER, user_id TEXT, ok INTEGER,
      why TEXT, ip TEXT, outside INTEGER, agent TEXT, known INTEGER, home_ip INTEGER)`)
  const signIns = new SignIns({
    db: {
      get: (sql, ...x) => db.prepare(sql).get(...x),
      all: (sql, ...x) => db.prepare(sql).all(...x),
      run: (sql, ...x) => db.prepare(sql).run(...x),
    },
    changed: () => {}, log: (_level, text) => { throw new Error(text) },
  }, (ua) => ua)
  const by = (agent, ip = '203.0.113.5') => ({ ip, outside: true, req: { headers: { 'user-agent': agent } } })
  const lines = (ok) => signIns.list().filter((x) => x.ok === ok).map((x) => `${x.agent} ${x.times}`).sort()
  for (const agent of ['Chrome on Mac', 'Chrome on Android', 'Chrome on Mac']) signIns.note(by(agent), { userId: 'x' })
  assert.deepEqual(lines(true), ['Chrome on Android 1', 'Chrome on Mac 2'])
  for (let i = 0; i < 500; i++) signIns.note(by('Tool ' + i), { userId: 'x', why: 'wrong' })
  assert.deepEqual(lines(false), [`${SEVERAL} 500`], 'one address guessing is one line, whatever it says it is')
  for (let i = 0; i < 500; i++) signIns.note(by('App ' + i, '203.0.113.6'), { userId: 'x' })
  const other = signIns.list().filter((x) => x.ip === '203.0.113.6')
  assert.ok(other.length <= 8, `${other.length} lines`)
  assert.equal(other.reduce((n, x) => n + x.times, 0), 500, 'and none of them is lost')
  db.close()
})

test('a profile that goes takes its reminders and passwords along, and leaves its recordings to who removed it', async () => {
  const { Auth } = await load('http', 'auth.ts')
  const { Db } = await load('db', 'sqlite.ts')
  const db = new Db(':memory:')
  const auth = new Auth(db)
  const boss = await auth.createUser('Boss', 'admin')
  const gone = await auth.createUser('Gone', 'user')
  const book = (id, kind, userId) =>
    db.run('INSERT INTO schedules (id, data, start, status) VALUES (?, ?, 1, ?)', id, JSON.stringify({ id, kind, userId }), 'pending')
  book('a', 'remind', gone.id)
  book('b', 'record', gone.id)
  book('c', 'remind', boss.id)
  db.run('INSERT INTO series_rules (id, data) VALUES (?, ?)', 'r', JSON.stringify({ id: 'r', userId: gone.id }))
  for (const key of ['apppw:', 'notify:', 'linkSalt:']) { db.kvSet(key + gone.id, 'x'); db.kvSet(key + boss.id, 'x') }
  auth.deleteUser(gone.id, boss.id)
  assert.deepEqual(db.docs('schedules').all('ORDER BY id').map((x) => [x.id, x.userId]), [['b', boss.id], ['c', boss.id]])
  assert.equal(db.docs('series_rules').get('r').userId, boss.id)
  assert.deepEqual(db.all("SELECT key FROM kv WHERE key <> 'secret' ORDER BY key").map((x) => x.key),
    ['apppw:', 'linkSalt:', 'notify:'].map((x) => x + boss.id))
  db.close()
})

test('a setting of the wrong kind is left as it was, and a User-Agent can always be sent', async () => {
  const set = async (patch) => (await call('PATCH', '/api/admin/settings', patch, asAdmin())).body
  const odd = await set({ guideDays: 'many', recordingsDir: null, outGuide: 'yes', userAgent: 'VLC\r\n✓ 3.0' })
  assert.deepEqual([odd.guideDays, odd.recordingsDir, odd.outGuide, odd.userAgent], [8, '', true, 'VLC 3.0'])
  assert.match((await set({ userAgent: '  ' })).userAgent, /^VLC\/3/)
  // (nor is a recordings folder taken that isn't there: the first recording would find out)
  assert.match((await set({ recordingsDir: '/no/such/folder' })).error, /no such folder/)
})

test('libraries in a backup file come back at home, without the folders that are not there', async () => {
  const lib = { id: 'mine', name: 'Films', kind: 'movies', paths: [dataDir, join(dataDir, 'not there')], enabled: false }
  const away = await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, out(180))
  const put = async (libraries, headers) => (await call('POST', '/api/restore', { libraries }, headers)).body.libraries
  assert.deepEqual(await put([lib], { cookie: away.cookie, ...out(180) }), { back: 0, foldersMissing: 0 }, 'not from outside')
  assert.deepEqual(await put([lib, { ...lib, id: 'none', paths: ['/not/there'] }], asAdmin()), { back: 1, foldersMissing: 2 })
  const list = (await call('GET', '/api/libraries', null, asAdmin())).body
  assert.deepEqual(list.map((l) => [l.id, l.paths]), [['mine', [dataDir]]])
  await call('DELETE', '/api/libraries/mine', null, asAdmin())
})

test('a sign-in that is never finished does not hold its connection', async () => {
  const closed = await new Promise((resolve) => {
    const c = net.connect(SERVER, '127.0.0.1', () =>
      c.write('POST /api/login HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000\r\n\r\n{'))
    const late = setTimeout(() => { c.destroy(); resolve(false) }, 20_000)
    c.on('error', () => undefined)
    c.on('close', () => { clearTimeout(late); resolve(true) })
  })
  assert.equal(closed, true)
})

test('somebody else who sends a set-up at the same moment is not a second admin', async () => {
  const { Auth } = await load('http', 'auth.ts')
  const { Db } = await load('db', 'sqlite.ts')
  const db = new Db(':memory:')
  const auth = new Auth(db)
  const both = await Promise.allSettled(['One', 'Two'].map((name) => auth.createUser(name, 'admin', 'pw', false, true)))
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(both.find((x) => x.reason).reason.status, 409)
  const same = await Promise.allSettled([1, 2].map(() => auth.createUser('Kim', 'user', 'pw')))
  assert.deepEqual(same.map((x) => x.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(auth.users().length, 2)
  db.close()
})

test('the parental PIN: tries sent together count, and another address is no way to more of them', async () => {
  const { Tries } = await load('http', 'tries.ts')
  const tries = new Tries()
  const upTo = (who) => { let n = 0; while (n < 100 && tries.beginPin(typeof who === 'function' ? who(n) : who)) n++; return n }
  assert.equal(upTo('pin:kid'), 5)
  assert.equal(upTo('pin:parent'), 5, 'a child keeps nobody else out')
  // Getting into a profile without a password: fifteen, however many addresses there are
  assert.equal(upTo((n) => 'login:192.168.1.' + n), 15)
  const right = new Tries()
  for (let i = 0; i < 4; i++) right.beginPin('pin:x')
  right.beginPin('pin:x')()
  let more = 0
  while (right.beginPin('pin:x')) more++
  assert.equal(more, 5, 'the right one clears the wrong ones')

  assert.equal((await call('POST', '/api/parental/pin', { pin: '4821' }, asAdmin())).status, 200)
  const made = (await call('POST', '/api/users', { name: 'Tess', password: 'pw' }, asAdmin())).body
  try {
    const { cookie } = await call('POST', '/api/login', { userId: made.id, password: 'pw' }, REMOTE)
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      call('POST', '/api/parental/unlock', { pin: '000' + (i % 10) }, { cookie, 'x-forwarded-for': `192.168.1.${60 + i}` })))
    assert.deepEqual([403, 429].map((x) => answers.filter((a) => a.status === x).length), [5, 15])
  } finally {
    assert.equal((await call('POST', '/api/parental/pin', { pin: null, current: '4821' }, asAdmin())).status, 200)
    await call('DELETE', '/api/users/' + made.id, null, asAdmin())
  }
})

test('what makes no sense is refused in words, and is no fault of the server', async () => {
  const send = async (path, text, headers = {}) => (await fetch(base + path, {
    method: 'POST', body: text, headers: { 'content-type': 'application/json', ...headers },
  })).status
  for (const text of ['null', '7', '"x"', '[]', '{', '{"name":5}', `{"userId":"${admin.id}","password":123456}`]) {
    assert.equal(await send('/api/login', text), 400, text)
  }
  assert.equal(await send('/api/users', '{"name":"Num","password":123456}', asAdmin()), 400)
  await call('POST', '/api/parental/pin', { pin: '4821' }, asAdmin())
  try {
    assert.equal(await send('/api/parental/unlock', '{"pin":4821}', asAdmin()), 400)
    assert.equal(await send('/api/parental/pin', '{"pin":1234,"current":"4821"}', asAdmin()), 400)
  } finally {
    await call('POST', '/api/parental/pin', { pin: null, current: '4821' }, asAdmin())
  }
  assert.equal((await raw('//', {})).status, 400)
  const log = (await call('GET', '/api/admin/logs?level=error', null, asAdmin())).body
  assert.deepEqual(log.map((x) => x.msg), [])
})

test('the same fault over and over is one line in the log', async () => {
  const { logFault, setHttpErrorLog } = await load('http', 'router.ts')
  const said = []
  setHttpErrorLog((x) => said.push(x))
  const fail = (what) => new Error('no such ' + what)
  for (let i = 0; i < 500; i++) logFault('GET /x' + i, fail(i))
  logFault('GET /y', new Error('another'))
  assert.equal(said.length, 2)
  assert.match(said[0], /^GET \/x0: Error: no such 0/)
})

test("a kids profile isn't told of what it may not see, by its id either; and nobody but an admin of the provider", async () => {
  const list = `#EXTM3U
#EXTINF:-1 group-title="News",News One
http://provider.example/live/1.ts
#EXTINF:-1 group-title="XXX Adult",Late One
http://provider.example/live/2.ts
#EXTINF:-1 group-title="XXX Adult",Late Film (2001)
http://provider.example/movie/3.mp4
`
  const src = (await call('POST', '/api/sources', { type: 'm3u', name: 'Mixed', enabled: true, proxy: 'off' }, asAdmin())).body
  const kid = (await call('POST', '/api/users', { name: 'Kid', password: 'pw', kids: true }, asAdmin())).body
  const grown = (await call('POST', '/api/users', { name: 'Grown', password: 'pw' }, asAdmin())).body
  try {
    await fetch(`${base}/api/sources/${src.id}/upload`, { method: 'POST', body: list, headers: asAdmin() })
    const as = async (u) => ({ cookie: (await call('POST', '/api/login', { userId: u.id, password: 'pw' })).cookie })
    const [little, big] = [await as(kid), await as(grown)]
    let channels = []
    for (let i = 0; i < 60 && channels.length < 2; i++) {
      channels = (await call('GET', '/api/channels?group=all', null, asAdmin())).body
      await sleep(100)
    }
    const late = channels.find((c) => c.name === 'Late One').id
    const news = channels.find((c) => c.name === 'News One').id
    const film = (await call('GET', '/api/vod?kind=movie', null, asAdmin())).body.find((m) => /Late Film/.test(m.name)).id
    const status = async (path, who) => (await call('GET', path, null, who)).status
    for (const path of [
      `/api/channels/${late}`, `/api/channels/${late}/streams`, `/api/movies/${film}`, `/api/versions?kind=movie&id=${film}`,
      `/api/art/movie/${film}`, `/api/details/movie/${film}`,
    ]) assert.equal(await status(path, little), 404, path)
    assert.equal(await status(`/api/channels/${late}`, big), 200)
    assert.equal(await status(`/api/movies/${film}`, big), 200)
    assert.equal(await status(`/api/channels/${news}`, little), 200)
    // What it had begun before it was a kids profile, reminders, and other people's series rules
    const place = { itemId: film, kind: 'movie', position: 600, duration: 6000, title: 'Late Film' }
    for (const who of [little, big]) await call('POST', '/api/restore', { user: { progress: [place] } }, who)
    const begun = async (who) => (await call('GET', '/api/continue', null, who)).body.length
    assert.deepEqual([await begun(little), await begun(big)], [0, 1])
    const start = Date.now() + 3600_000
    const book = { kind: 'remind', channelId: late, start, stop: start + 1000, title: 'Late', on: true }
    assert.equal((await call('POST', '/api/schedules/toggle', book, little)).status, 404)
    await call('POST', '/api/rules', { title: 'Something Late' }, big)
    await call('POST', '/api/rules', { title: 'Cartoons' }, little)
    const rules = async (who) => (await call('GET', '/api/rules', null, who)).body.map((x) => x.title).sort()
    assert.deepEqual([await rules(little), await rules(big)], [['Cartoons'], ['Cartoons', 'Something Late']])
    // Where the lists come from
    await call('POST', '/api/sources', { ...src, enabled: false, url: 'http://provider.example/list.m3u' }, asAdmin())
    const told = (await call('GET', '/api/sources', null, big)).body
    assert.doesNotMatch(JSON.stringify(told), /provider\.example|XXX/)
    assert.equal(told.find((x) => x.id === src.id).name, 'Mixed')
  } finally {
    for (const u of [kid, grown]) await call('DELETE', '/api/users/' + u.id, null, asAdmin())
    for (const x of (await call('GET', '/api/rules', null, asAdmin())).body) await call('DELETE', '/api/rules/' + x.id, null, asAdmin())
    await call('DELETE', '/api/sources/' + src.id, null, asAdmin())
  }
})

test("an admin outside can't have the server ask the home's other devices for anything", async () => {
  const asked = []
  const device = http.createServer((req, res) => { asked.push(req.url); res.end('#EXTM3U\n') })
  await new Promise((resolve) => device.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${device.address().port}`
  const away = await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' }, out(181))
  const there = { cookie: away.cookie, ...out(181) }
  const m3u = { type: 'm3u', name: 'Router', enabled: true, proxy: 'off', url: url + '/list' }
  const xtream = { type: 'xtream', name: 'Router', enabled: true, proxy: 'off', server: url, username: 'a', password: 'b' }
  try {
    for (const [path, body] of [
      ['/api/sources/test', m3u], ['/api/sources/test', xtream], ['/api/sources/offers', xtream],
      ['/api/servers/test', { type: 'jellyfin', url, token: 'x' }], ['/api/servers', { type: 'plex', url, token: 'x' }],
    ]) assert.ok((await call('POST', path, body, there)).status >= 400, path)
    const saved = (await call('POST', '/api/sources', { ...m3u, publicOnly: false, refresh: true }, there)).body
    const status = async () =>
      (await call('GET', '/api/sources', null, asAdmin())).body.find((x) => x.id === saved.id).status
    for (let i = 0; i < 60 && !await status(); i++) await sleep(100)
    assert.match(await status(), /private network/i)
    const guide = (await call('POST', '/api/epg', { name: 'Router', enabled: true, url: url + '/guide', refresh: true }, there)).body
    await sleep(500)
    assert.deepEqual(asked, [])
    // Saved at home it is read as ever
    await call('POST', '/api/sources', { ...saved, refresh: true }, asAdmin())
    for (let i = 0; i < 60 && !asked.length; i++) await sleep(100)
    assert.deepEqual(asked, ['/list'])
    await call('DELETE', '/api/sources/' + saved.id, null, asAdmin())
    await call('DELETE', '/api/epg/' + guide.id, null, asAdmin())
  } finally { device.close() }
})

test('at home, wrong passwords for one profile do not keep another without a password shut', async () => {
  const shut = (await call('POST', '/api/users', { name: 'Locked', password: 'pw' }, asAdmin())).body
  const open = (await call('POST', '/api/users', { name: 'Open too' }, asAdmin())).body
  const tv = { 'x-forwarded-for': '192.168.1.77' }
  try {
    for (let i = 0; i < 10; i++) await call('POST', '/api/login', { userId: shut.id, password: 'x' }, tv)
    assert.equal((await call('POST', '/api/login', { userId: shut.id, password: 'pw' }, tv)).status, 429)
    assert.equal((await call('POST', '/api/login', { userId: open.id }, tv)).status, 200)
  } finally {
    for (const u of [shut, open]) await call('DELETE', '/api/users/' + u.id, null, asAdmin())
  }
})

test('a program that keeps no cookies but its sign-in is one device', async () => {
  const token = (await call('POST', '/api/login', { userId: admin.id, password: 'hunter22' })).body.token
  const devices = async () => (await call('GET', '/api/devices', null, asAdmin())).body.length
  const before = await devices()
  for (let i = 0; i < 5; i++) await call('GET', '/api/me', null, { authorization: 'Bearer ' + token })
  assert.equal(await devices() - before, 1)
})

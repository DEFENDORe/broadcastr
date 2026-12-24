// Who may sign in from where, and what proxied content is allowed to do.
//   npm test   (npm run build first)
//
// "Another device" is simulated with an X-Forwarded-For header: the server treats anything that
// came through a proxy as not being its own computer.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'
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
  for (const path of ['/api/vod', '/api/vod/', '/api/vod//', '/api/recordings/']) {
    assert.equal((await call('GET', path + st)).status, 401, path)
  }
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

test('public-only requests check every redirect', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'bcr-fetch-')), 'fetch.mjs')
  buildSync({
    entryPoints: [join(here, '..', 'src', 'net', 'fetch.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  })
  const { upstream } = await import(pathToFileURL(out).href)
  const real = globalThis.fetch
  const asked = []
  // A public address that answers with a redirect onto the local network
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    return new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } })
  }
  try {
    await assert.rejects(upstream('http://93.184.216.34/logo.png', { publicOnly: true }), /private network/i)
    assert.deepEqual(asked, ['http://93.184.216.34/logo.png'], 'the local address was never requested')
    // and a redirect that never ends gives up
    globalThis.fetch = async (url) => new Response(null, { status: 302, headers: { location: String(url) + '0' } })
    await assert.rejects(upstream('http://93.184.216.34/a', { publicOnly: true }), /too many redirects/i)
  } finally { globalThis.fetch = real }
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

// Remote access from end to end (remote/remote.ts): the built server with a pretend router, a pretend
// certificate authority. The bare address, a domain of the admin's own; the address changing; and who may
// turn it on.
//   npm test   (npm run build first)
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import https from 'node:https'
import net from 'node:net'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'
import { fakeRouter } from './fakeRouter.mjs'
import { fakeAcme } from './fakeAcme.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SERVER = 7793
const [TLS, PROOFS] = [SERVER + 1, SERVER + 2]
const base = `http://127.0.0.1:${SERVER}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let server, dataDir, router, ca, cookie

async function call (method, path, body, headers = {}) {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, body: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }
}
/** Waits until remote access has settled, and says how */
async function settled (fits = () => true) {
  for (let i = 0; i < 150; i++) {
    const { access } = (await call('GET', '/api/admin/remote')).body
    if (access && !access.doing && fits(access)) return access
    await sleep(200)
  }
  throw new Error('remote access did not settle: ' + JSON.stringify((await call('GET', '/api/admin/remote')).body.access))
}
/** A request over the listener for outside, trusting the pretend authority and nobody else */
const overTls = (name, path = '/api/status') => new Promise((resolve, reject) => {
  const req = https.get({
    host: '127.0.0.1', port: TLS, path, servername: net.isIP(name) ? undefined : name, ca: readFileSync(ca.ca),
    checkServerIdentity: (_h, cert) => {
      const alt = new X509Certificate(cert.raw).subjectAltName ?? ''
      return alt.includes(name) ? undefined : new Error(`the certificate is for ${alt}`)
    },
  }, (res) => {
    let text = ''
    res.on('data', (c) => { text += c })
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(text) }))
  })
  req.on('error', reject)
})

before(async () => {
  router = await fakeRouter({ give: (wanted) => wanted === 443 ? TLS : undefined })
  ca = await fakeAcme({ httpPort: PROOFS })
  dataDir = mkdtempSync(join(tmpdir(), 'bcr-remote-'))
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dataDir],
    {
      stdio: 'ignore',
      env: {
        ...process.env,
        BROADCASTR_TEST_ROUTER: JSON.stringify({ gateways: ['127.0.0.1'], pmpPort: router.port, upnp: [] }),
      },
    }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break
    await sleep(250)
  }
  cookie = (await call('POST', '/api/setup', { name: 'Admin', password: 'a password' })).cookie
  assert.equal((await call('PATCH', '/api/admin/settings', { acmeApi: ca.directory })).status, 200)
})

after(async () => {
  for (const x of [router, ca]) x?.close()
  await cleanUp(server, dataDir)
})

test('off until an admin turns it on, and only from home', async () => {
  const state = (await call('GET', '/api/admin/remote')).body
  assert.equal(state.access.mode, 'off')
  await assert.rejects(overTls('anything'), /ECONNREFUSED/)
  const outside = { 'x-forwarded-for': '198.51.100.99' }
  for (const patch of [{ remote: 'ip' }, { remoteDomain: 'evil.example' }, { acmeApi: 'http://evil.example' }]) {
    const r = await call('PATCH', '/api/admin/settings', patch, outside)
    assert.deepEqual([r.status, r.body.code], [403, 'home_only'], JSON.stringify(patch))
  }
  assert.equal((await call('POST', '/api/admin/remote/again', {}, outside)).status, 403)
  assert.deepEqual(router.asked, [])
})

test('the bare address: proven on port 80, which the router is asked for and given back', async () => {
  router.asked.length = 0
  assert.equal((await call('PATCH', '/api/admin/settings', { remote: 'ip' })).status, 200)
  const access = await settled((a) => a.cert?.name === '203.0.113.7')
  assert.deepEqual(
    [access.url, access.port.ok, access.port.how, access.port.external, access.publicIp, access.problem],
    [`https://203.0.113.7:${TLS}`, true, 'nat-pmp', TLS, '203.0.113.7', undefined]
  )
  assert.deepEqual(router.asked[0], { how: 'nat-pmp', internal: TLS, external: 443, life: 7200 })
  assert.deepEqual(ca.seen.orders.at(-1), { identifiers: [{ type: 'ip', value: '203.0.113.7' }], profile: 'shortlived' })
  assert.deepEqual(ca.seen.proofs.at(-1), { name: '203.0.113.7', how: 'http' })
  const for80 = router.asked.filter((a) => a.internal === PROOFS)
  assert.deepEqual(for80.map((a) => [a.external, a.life > 0]), [[80, true], [0, false]])
  // Over https it is the same server, and a browser is told to stay on https
  const answer = await overTls('203.0.113.7')
  assert.deepEqual([answer.status, answer.body.app], [200, 'broadcastr'])
  // Whoever comes in by that door is outside the home, and is shown no profiles to pick from
  assert.deepEqual([answer.body.outside, answer.body.byName, answer.body.users], [true, true, []])
  assert.match(answer.headers['strict-transport-security'], /max-age=\d+/)
  // Settings → Devices & apps has that address too, while it works
  assert.equal((await call('GET', '/api/out/info')).body.away, access.url)
  // Started again, it keeps its certificate
  await call('POST', '/api/admin/remote/again')
  await settled((a) => a.url)
  assert.equal(ca.seen.orders.length, 1)
  // Nothing but the proof is ever served there
  assert.equal((await fetch(`http://127.0.0.1:${PROOFS}/api/status`)).status, 404)
  // Another address: another certificate, by itself
  router.moveTo([203, 0, 113, 99])
  await call('POST', '/api/admin/remote/again')
  const moved = await settled((a) => a.cert?.name === '203.0.113.99')
  assert.equal(moved.url, `https://203.0.113.99:${TLS}`)
  assert.equal((await overTls('203.0.113.99')).status, 200)
})

test('a router that keeps port 80 to itself, where it was forwarded by hand', async () => {
  router.keepsBelow(1024)
  router.asked.length = 0
  router.moveTo([203, 0, 113, 50])
  await call('POST', '/api/admin/remote/again')
  const access = await settled((a) => a.cert?.name === '203.0.113.50')
  // (the port it handed out in place of 80 was given back)
  const for80 = router.asked.filter((a) => a.internal === PROOFS)
  assert.deepEqual(for80.map((a) => [a.external, a.life > 0]), [[80, true], [0, false]])
  // Somebody had forwarded 80 by hand, as the certificate came: nobody is told to do so again
  assert.equal(access.proofPort, 0)
  router.keepsBelow(0)
})

test("a domain of the admin's own", async () => {
  assert.equal((await call('PATCH', '/api/admin/settings', { remote: 'domain', remoteDomain: 'not a name' })).status, 200)
  assert.match((await settled((a) => a.problem)).problem, /Type the name your domain gives this server/)
  await call('PATCH', '/api/admin/settings', { remoteDomain: 'TV.Mine.Example' })
  const access = await settled((a) => a.cert?.name === 'tv.mine.example')
  assert.equal(access.url, `https://tv.mine.example:${TLS}`)
  assert.deepEqual(ca.seen.proofs.at(-1), { name: 'tv.mine.example', how: 'http' })
  assert.equal((await overTls('tv.mine.example')).status, 200)
})

test('a port of the admin\'s own choosing is the one the router is asked for', async () => {
  router.asked.length = 0
  await call('PATCH', '/api/admin/settings', { remotePort: 50123 })
  const access = await settled((a) => a.port.external === 50123 && a.url)
  assert.equal(access.url, `https://tv.mine.example:50123`)
  assert.ok(router.asked.some((a) => a.internal === TLS && a.external === 50123 && a.life > 0))
  // (what is no port is the usual one)
  await call('PATCH', '/api/admin/settings', { remotePort: 99999 })
  assert.equal((await settled((a) => a.port.external !== 50123 && a.url)).port.external, TLS)
  await call('PATCH', '/api/admin/settings', { remotePort: 443 })
  await settled((a) => a.url)
})

test('a provider that shares one address between homes is said to be that', async () => {
  router.moveTo([100, 64, 1, 2])
  await call('PATCH', '/api/admin/settings', { remote: 'ip' })
  assert.match((await settled((a) => a.problem)).problem, /shares one address between several homes/)
  router.moveTo([203, 0, 113, 7])
})

test('what the authority refuses is said, and turned off it is gone from the router too', async () => {
  ca.refuse({ type: 'rateLimited', detail: 'too many certificates' })
  await call('PATCH', '/api/admin/settings', { remote: 'domain', remoteDomain: 'other.mine.example' })
  assert.match((await settled((a) => a.problem)).problem, /too many certificates/)
  router.asked.length = 0
  await call('PATCH', '/api/admin/settings', { remote: 'off' })
  await settled((a) => a.mode === 'off')
  assert.deepEqual(router.asked.map((a) => [a.internal, a.external, a.life]), [[TLS, 0, 0]])
  await assert.rejects(overTls('tv.mine.example'), /ECONNREFUSED/)
})

// How remote access is set up and kept (remote/remote.ts by itself, without a server): what is given up when it is
// turned off, how often a certificate is asked for, and what a router may do meanwhile. Ports 18800 to 18802.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRouter } from './fakeRouter.mjs'
import { fakeAcme } from './fakeAcme.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-remote-')), 'remote.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/remote/remote.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { Remote } = await import(pathToFileURL(out).href)
const MAIN = 18800
const [TLS, PROOFS] = [MAIN + 1, MAIN + 2]
const MINUTES = 60_000

let ca
const running = []
before(async () => { ca = await fakeAcme({ httpPort: PROOFS }) })
afterEach(async () => {
  for (const stop of running.splice(0)) await stop()
  ca.refuse(undefined)
})
after(() => ca.close())

/** Remote access with a pretend router, started; `later` makes that much time go by for it */
async function start (settings = {}, routerIs = {}, kv = new Map()) {
  const router = await fakeRouter(routerIs)
  process.env.BROADCASTR_TEST_ROUTER = JSON.stringify({ gateways: ['127.0.0.1'], pmpPort: router.port, upnp: [] })
  const listeners = []
  const told = []
  const app = {
    settings: {
      remote: 'domain', remoteDomain: 'tv.mine.example', remotePort: 443, remoteOpenPort: true, acmeApi: ca.directory,
      ...settings,
    },
    log: () => undefined, onSettings: (f) => listeners.push(f), changed: () => undefined,
    db: { kvGet: (k) => kv.get(k), kvSet: (k, v) => { kv.set(k, v) } },
    phone: { tell: (n) => told.push(n) },
  }
  const remote = new Remote(app, { mainPort: MAIN, onRequest: (_q, res) => res.end() })
  // (the pretend address is nobody's: nothing is sent there)
  remote.reachable = async () => undefined
  running.push(async () => { await remote.stop(); router.close() })
  remote.start()
  return {
    remote, router, kv, told,
    change: (patch) => {
      const was = app.settings
      app.settings = { ...was, ...patch }
      for (const f of listeners) f(app.settings, was)
    },
    later: (ms) => {
      remote.settledAt -= ms
      remote.askedAt -= ms
      const tries = kv.get('remote.tries')
      if (tries) kv.set('remote.tries', { ...tries, next: tries.next - ms })
    },
    /** What the timer does every few minutes, and whatever comes of it */
    look: async () => {
      await remote.look()
      for (let q; q !== remote.queue;) { q = remote.queue; await q }
    },
  }
}
const isOpen = () => new Promise((resolve) => {
  const s = net.connect(TLS, '127.0.0.1', () => { s.destroy(); resolve(true) })
  s.on('error', () => resolve(false))
})
const forTls = (router) => router.asked.filter((a) => a.internal === TLS).map((a) => [a.external, a.life > 0])

test("a certificate that doesn't come: one account, and asked for less and less often", async () => {
  ca.refuse({ type: 'unauthorized', detail: 'nobody there' })
  const accounts = ca.seen.accounts
  const at = await start()
  await at.remote.queue
  const refused = ca.seen.refused
  assert.match(at.remote.state.problem, /nobody there/)
  assert.equal(at.remote.state.url, undefined)
  for (let i = 0; i < 3; i++) await at.look()
  assert.equal(ca.seen.refused, refused, 'not every five minutes')
  at.later(16 * MINUTES)
  await at.look()
  assert.equal(ca.seen.refused, refused + 1)
  at.later(16 * MINUTES)
  await at.look()
  assert.equal(ca.seen.refused, refused + 1, 'the second pause is longer')
  assert.match(at.remote.state.problem, /nobody there/, 'and what is wrong is still said')
  at.later(16 * MINUTES)
  await at.look()
  assert.equal(ca.seen.refused, refused + 2)
  assert.equal(ca.seen.accounts, accounts + 1)
  // Somebody who has put it right needn't wait
  ca.refuse(undefined)
  await at.remote.again()
  assert.equal(at.remote.state.problem, undefined)
  assert.equal(at.remote.state.url, 'https://tv.mine.example')
})

test('when the authority says how long to wait, "Try again" waits as well', async () => {
  ca.refuse({ type: 'rateLimited', detail: 'too many', after: 7200 })
  const at = await start()
  await at.remote.queue
  const refused = ca.seen.refused
  await at.remote.again()
  assert.equal(ca.seen.refused, refused)
  at.later(125 * MINUTES)
  await at.remote.again()
  assert.equal(ca.seen.refused, refused + 1)
})

test('turned off while it is being set up: closed at once, and gone from the router', async () => {
  const silent = http.createServer(() => undefined)
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const at = await start({ acmeApi: `http://127.0.0.1:${silent.address().port}/` })
  while (at.remote.state.doing !== 'Getting a certificate…') await new Promise((r) => setTimeout(r, 20))
  assert.equal(await isOpen(), true)
  const began = Date.now()
  at.change({ remote: 'off' })
  assert.equal(await isOpen(), false)
  await at.remote.queue
  assert.ok(Date.now() - began < 3000)
  assert.equal(at.remote.state.mode, 'off')
  assert.deepEqual(forTls(at.router), [[443, true], [0, false]])
  silent.close()
  silent.closeAllConnections()
})

test('stopped while the router is being asked, what it opened is taken away again', async () => {
  const at = await start()
  while (!at.router.asked.length) await new Promise((r) => setTimeout(r, 2))
  await at.remote.stop()
  assert.deepEqual(forTls(at.router).at(-1), [0, false])
  assert.equal(await isOpen(), false)
})

test('a second router in the home is not carrier NAT: a domain works, a bare address is said not to', async () => {
  const at = await start({ remoteOpenPort: false }, { publicIp: [192, 168, 1, 5] })
  await at.remote.queue
  assert.deepEqual([at.remote.state.url, at.remote.state.behind], ['https://tv.mine.example', '192.168.1.5'])
  await at.look()
  at.change({ remote: 'ip' })
  await at.remote.queue
  assert.match(at.remote.state.problem, /Another router is in front of yours/)
  assert.equal(at.remote.state.url, undefined)
  at.router.moveTo([0, 0, 0, 0])
  await at.remote.again()
  assert.match(at.remote.state.problem, /no connection to the internet right now/)
  at.router.moveTo([100, 70, 1, 1])
  await at.remote.again()
  assert.match(at.remote.state.problem, /carrier NAT/)
})

test('the port the router gave is kept, and a changed one is told without the address', async () => {
  let given = 2000
  const at = await start({}, { give: (wanted) => (wanted === 443 ? given++ : undefined) })
  await at.remote.queue
  assert.equal(at.remote.state.url, 'https://tv.mine.example:2000')
  await at.remote.again()
  await at.look()
  assert.equal(at.remote.state.url, 'https://tv.mine.example:2000')
  assert.deepEqual(at.told, [])
  at.change({ remotePort: 8443 })
  await at.remote.queue
  assert.equal(at.remote.state.url, 'https://tv.mine.example:8443')
  assert.equal(at.told.length, 1)
  assert.doesNotMatch(JSON.stringify(at.told), /mine\.example/)
})

test('asked for again at every look, and a router that had no answer is asked again before long', async () => {
  const at = await start()
  await at.remote.queue
  const asked = () => at.router.asked.filter((a) => a.internal === TLS).length
  const n = asked()
  await at.look()
  assert.equal(asked(), n + 1)
  at.router.quiet(true)
  await at.look()
  assert.equal(at.remote.state.port.ok, false)
  at.router.quiet(false)
  at.later(16 * MINUTES)
  await at.look()
  assert.equal(at.remote.state.port.ok, true)
})

test('port 80 is where the certificate is proven, and never the port for outside', async () => {
  const at = await start({ remotePort: 80 })
  await at.remote.queue
  assert.equal(at.remote.state.port.external, 443)
  assert.equal(at.remote.state.proofPort, 0)
})

test('a proof nobody could see, as the router keeps port 80 to itself: where to forward it is said', async () => {
  // (this authority looks where nothing is)
  const blind = await fakeAcme({ httpPort: 1 })
  const at = await start({ acmeApi: blind.directory }, { from: 1024 })
  await at.remote.queue
  assert.match(at.remote.state.problem, /^A certificate for a domain of your own is checked on port 80, which your/)
  assert.equal(at.remote.state.proofPort, PROOFS)
  // Anything else that goes wrong says nothing of port 80
  blind.refuse({ type: 'serverInternal', detail: 'a bad day' })
  await at.remote.again()
  assert.match(at.remote.state.problem, /^Let's Encrypt refused: a bad day/)
  assert.equal(at.remote.state.proofPort, 0)
  blind.close()
})

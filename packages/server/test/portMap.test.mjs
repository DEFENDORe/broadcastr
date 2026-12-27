// Asking a router to open a port (remote/portMap.ts), with pretend routers for each of the ways they know:
// PCP, NAT-PMP and UPnP.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { buildSync } from 'esbuild'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRouter } from './fakeRouter.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-portmap-')), 'portMap.mjs')
const source = join(root, 'packages/server/src/remote/portMap.ts')
buildSync({
  // (what reads Linux's table of routes is nobody else's, and is wanted here)
  stdin: { contents: readFileSync(source, 'utf8') + '\nexport { gatewayIn }', loader: 'ts', resolveDir: dirname(source) },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { openPort, renewPort, closePort, publicAddress, NoMapping, gatewayIn } = await import(pathToFileURL(out).href)

const closing = []
after(() => { for (const c of closing) c() })
const udpRouter = async (opts) => { const r = await fakeRouter(opts); closing.push(r.close); return r }

/** A router that speaks UPnP: its description, and the three things asked of its service */
const upnpRouter = async ({ onlyForGood = false, taken = false, service = 'WANIPConnection:1' } = {}) => {
  const asked = []
  let ip = '198.51.100.4'
  const server = http.createServer(async (req, res) => {
    if (req.url === '/desc.xml') {
      res.end(`<root><device><serviceList>
        <service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType>
          <controlURL>/ctl/L3F</controlURL></service>
        <service><serviceType>urn:schemas-upnp-org:service:${service}</serviceType>
          <controlURL>/ctl/IPConn</controlURL></service></serviceList></device></root>`)
      return
    }
    let body = ''
    for await (const c of req) body += c
    const action = /#(\w+)"/.exec(req.headers.soapaction)[1]
    const arg = (n) => new RegExp(`<${n}>([^<]*)</${n}>`).exec(body)?.[1]
    const fail = (code, text) => {
      res.writeHead(500)
      res.end(`<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>${code}</errorCode>
        <errorDescription>${text}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`)
    }
    if (action === 'GetExternalIPAddress') {
      res.end('<s:Envelope><s:Body><u:GetExternalIPAddressResponse><NewExternalIPAddress>'
        + ip + '</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>')
      return
    }
    asked.push({
      action, external: Number(arg('NewExternalPort')), internal: Number(arg('NewInternalPort')),
      client: arg('NewInternalClient'), lease: arg('NewLeaseDuration'), text: arg('NewPortMappingDescription'),
    })
    if (action === 'AddPortMapping' && taken) return fail(718, 'ConflictInMappingEntry')
    if (action === 'AddPortMapping' && onlyForGood && arg('NewLeaseDuration') !== '0') {
      return fail(725, 'OnlyPermanentLeasesSupported')
    }
    res.end('<s:Envelope><s:Body/></s:Envelope>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  closing.push(() => server.close())
  return { location: `http://127.0.0.1:${server.address().port}/desc.xml`, asked, moveTo: (to) => { ip = to } }
}

const HERE = { gateways: ['127.0.0.1'], upnp: [] }

test('NAT-PMP: the port is opened, with the address the home has out there, kept and taken away again', async () => {
  const router = await udpRouter()
  const m = await openPort(7701, 443, { ...HERE, pmpPort: router.port })
  assert.deepEqual(
    [m.how, m.external, m.internal, m.publicIp, m.lifetime], ['nat-pmp', 443, 7701, '203.0.113.7', 7200]
  )
  assert.equal((await renewPort(m)).external, 443)
  await closePort(m)
  assert.deepEqual(router.asked.map((a) => [a.external, a.life]), [[443, 7200], [443, 7200], [0, 0]])
  assert.equal(await publicAddress({ ...HERE, pmpPort: router.port }), '203.0.113.7')
})

test('PCP goes first where a router knows it, and another port than was asked for is the one that counts', async () => {
  const router = await udpRouter({ pcp: true, give: 8443 })
  const m = await openPort(7701, 443, { ...HERE, pmpPort: router.port })
  assert.deepEqual([m.how, m.external, m.publicIp], ['pcp', 8443, '203.0.113.7'])
  await closePort(m)
  assert.deepEqual(router.asked.map((a) => [a.how, a.external, a.life]), [['pcp', 443, 7200], ['pcp', 0, 0]])
})

test('only that port will do: another one a router hands out is given back, and it says so', async () => {
  const router = await udpRouter({ pcp: true, from: 1024 })
  await assert.rejects(
    openPort(7702, 80, { ...HERE, pmpPort: router.port, exact: true }),
    (e) => e instanceof NoMapping && /doesn't give out port 80 \(it offered 1024\)/.test(e.message)
  )
  // (asked by PCP and by NAT-PMP, and each time what came was taken away again)
  assert.deepEqual(router.asked.map((a) => [a.how, a.external, a.life > 0]),
    [['pcp', 80, true], ['pcp', 0, false], ['nat-pmp', 80, true], ['nat-pmp', 0, false]])
  const m = await openPort(7702, 80, { ...HERE, pmpPort: router.port })
  assert.equal(m.external, 1024)
})

test('UPnP: asked of the service for the internet side, for this computer and nobody else', async () => {
  const router = await upnpRouter()
  const m = await openPort(7701, 443, { gateways: [], upnp: [router.location] })
  assert.deepEqual([m.how, m.external, m.publicIp, m.lifetime], ['upnp', 443, '198.51.100.4', 7200])
  assert.deepEqual(router.asked[0], {
    action: 'AddPortMapping', external: 443, internal: 7701, client: '127.0.0.1', lease: '7200', text: 'broadcastr',
  })
  await closePort(m)
  assert.equal(router.asked.at(-1).action, 'DeletePortMapping')
  assert.equal(await publicAddress({ gateways: [], upnp: [router.location] }), '198.51.100.4')
})

test('UPnP: a router that only keeps mappings for good, and one with a PPP connection', async () => {
  const router = await upnpRouter({ onlyForGood: true, service: 'WANPPPConnection:1' })
  const m = await openPort(7701, 443, { gateways: [], upnp: [router.location] })
  assert.equal(m.lifetime, 0)
  assert.deepEqual(router.asked.map((a) => a.lease), ['7200', '0'])
})

test('no way works: it says why in words', async () => {
  const taken = await upnpRouter({ taken: true })
  await assert.rejects(
    openPort(7701, 443, { gateways: [], upnp: [taken.location] }),
    (e) => e instanceof NoMapping && /port 443 is already used by another device/.test(e.message)
  )
  await assert.rejects(
    openPort(7701, 443, { gateways: [], upnp: [] }),
    (e) => e instanceof NoMapping && /didn't answer/.test(e.message) && e.tried.join() === 'PCP,NAT-PMP,UPnP'
  )
})

test('UPnP: kept, a mapping comes with the address the home has by then', async () => {
  const router = await upnpRouter()
  const m = await openPort(7701, 443, { gateways: [], upnp: [router.location] })
  router.moveTo('198.51.100.99')
  assert.equal((await renewPort(m)).publicIp, '198.51.100.99')
})

/** Something on the home network that calls itself a router */
const pretender = async (answer) => {
  const asked = []
  const server = http.createServer((req, res) => { asked.push(req.url); answer(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  closing.push(() => { server.close(); server.closeAllConnections() })
  return { asked, look: () => publicAddress({ gateways: [], upnp: [`http://127.0.0.1:${server.address().port}/desc.xml`] }) }
}

test('what calls itself a router can neither hold the server up nor send it elsewhere', async () => {
  // A page of spaces: read badly, that took minutes, and everything else stood still
  const spaces = await pretender((_q, res) => res.end('<URLBase>' + ' '.repeat(300_000)))
  let began = Date.now()
  assert.equal(await spaces.look(), undefined)
  assert.ok(Date.now() - began < 1500, `${Date.now() - began} ms`)
  // More than any description has, and one that never ends
  const endless = await pretender((_q, res) => {
    const more = () => { while (res.write('x'.repeat(65536))) { /* as much as it takes */ } }
    res.on('drain', more)
    more()
  })
  assert.equal(await endless.look(), undefined)
  const drips = await pretender((_q, res) => {
    const t = setInterval(() => res.write(' '), 100)
    res.on('close', () => clearInterval(t))
  })
  began = Date.now()
  assert.equal(await drips.look(), undefined)
  assert.ok(Date.now() - began < 7000, `${Date.now() - began} ms`)
  const elsewhere = await pretender((_q, res) => { res.writeHead(307, { location: '/other' }).end() })
  assert.equal(await elsewhere.look(), undefined)
  assert.deepEqual(elsewhere.asked, ['/desc.xml'])
})

test("the router in Linux's table of routes", () => {
  const table = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n'
    + 'eth0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n'
    + 'tun0\t00000000\t00000000\t0001\t0\t0\t0\t00000000\n'
    + 'eth0\t00000000\tFE01A8C0\t0003\t0\t0\t100\t00000000\n'
  assert.equal(gatewayIn(table), '192.168.1.254')
  assert.equal(gatewayIn('eth0 00000000 FE01A8C0 0003'), '192.168.1.254')
  assert.equal(gatewayIn(''), undefined)
})

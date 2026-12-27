// Asking the home's router to let a port in from the internet, the three ways routers know: PCP, NAT-PMP (its
// older form, on the same port) and UPnP. Each also says which address the home has out there. Nothing here is
// trusted: a router's answers are read with care, and a mapping is only ever asked for this computer itself.

import dgram from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import { shortText, upstream, type FetchOpts } from '../net/fetch'

export interface Mapping {
  how: 'pcp' | 'nat-pmp' | 'upnp'
  /** The port on the internet's side (a router may give another than was asked for) */
  external: number
  internal: number
  /** The home's address out there, when the router said it */
  publicIp?: string
  /** Seconds it is good for (0: until taken away) */
  lifetime: number
  /** What to ask again with, to keep it or take it away */
  via: Via
}
export type Via =
  | { how: 'pcp', gateway: string, port: number, nonce: string }
  | { how: 'nat-pmp', gateway: string, port: number }
  | { how: 'upnp', control: string, service: string, client: string }

/** Why no way worked, in words for the settings page */
export class NoMapping extends Error {
  constructor (message: string, public tried: string[]) { super(message) }
}

const PMP_PORT = 5351
const LIFETIME = 7200
/** An answer from a router over http, all of it: this long (ms) and this big (bytes) at most. Anything may answer. */
const HTTP_MS = 5000
const HTTP_MOST = 400_000
/** So many of those who call themselves a router are asked */
const MOST_ROUTERS = 8

// ---------------------------------------------------------------- finding the router

const run = (cmd: string, args: string[]) => new Promise<string>((resolve) => {
  execFile(cmd, args, { timeout: 3000, windowsHide: true }, (_e, out) => resolve(String(out ?? '')))
})

/**
 * The router in Linux's own table (/proc/net/route: name, destination, gateway, flags…): the line for everywhere,
 * which goes by a gateway. Addresses are in hex there, their bytes the wrong way round.
 */
function gatewayIn (table: string): string | undefined {
  for (const line of table.split('\n')) {
    const [, to, via, flags] = line.trim().split(/\s+/)
    if (to !== '00000000' || !/^[0-9a-f]{8}$/i.test(via ?? '') || !(parseInt(flags, 16) & 2)) continue
    return via.match(/../g)!.reverse().map((x) => parseInt(x, 16)).join('.')
  }
  return undefined
}

/** The router's address, as this computer's own routing table has it (best effort: none is fine) */
async function defaultGateway (): Promise<string | undefined> {
  const found = (text: string, re: RegExp) => {
    const m = re.exec(text)
    return m && net.isIPv4(m[1]) ? m[1] : undefined
  }
  if (process.platform === 'darwin') {
    return found(await run('/sbin/route', ['-n', 'get', 'default']), /gateway:\s*(\S+)/)
  }
  if (process.platform === 'win32') {
    return found(await run('route', ['print', '-4', '0.0.0.0']), /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)/m)
  }
  // (the kernel's own table first: a small container has no `ip`)
  return gatewayIn(await readFile('/proc/net/route', 'utf8').catch(() => ''))
    ?? found(await run('ip', ['-4', 'route', 'show', 'default']), /default via (\S+)/)
    ?? found(await run('/sbin/ip', ['-4', 'route', 'show', 'default']), /default via (\S+)/)
}

/** Where a router usually is on each of this computer's networks, when the routing table didn't say */
function likelyGateways (): string[] {
  const out: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue
      const base = a.address.split('.').slice(0, 3).join('.')
      out.push(base + '.1', base + '.254')
    }
  }
  return out
}

/** This computer's address as the router sees it: the one a mapping has to point at */
const addressTowards = (gateway: string) => new Promise<string | undefined>((resolve) => {
  const s = dgram.createSocket('udp4')
  s.on('error', () => { s.close(); resolve(undefined) })
  s.connect(9, gateway, () => {
    const mine = s.address().address
    s.close()
    resolve(mine)
  })
})

// ---------------------------------------------------------------- PCP and NAT-PMP

/** One question over UDP, asked again a few times (these protocols have no other way of being sure) */
function ask (gateway: string, port: number, msg: Buffer, fits: (b: Buffer) => boolean, waits = [250, 500, 1000]) {
  return new Promise<Buffer | undefined>((resolve) => {
    const s = dgram.createSocket('udp4')
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (b?: Buffer) => {
      clearTimeout(timer)
      try { s.close() } catch { /* closed */ }
      resolve(b)
    }
    s.on('error', () => done())
    s.on('message', (b, from) => { if (from.address === gateway && fits(b)) done(b) })
    let n = 0
    const send = () => {
      if (n >= waits.length) { done(); return }
      s.send(msg, port, gateway, (e) => { if (e) done() })
      timer = setTimeout(send, waits[n++])
    }
    send()
  })
}

const v4mapped = (ip: string) => {
  const b = Buffer.alloc(16)
  b[10] = b[11] = 0xff
  ip.split('.').forEach((x, i) => { b[12 + i] = Number(x) })
  return b
}
const fromMapped = (b: Buffer) =>
  b.subarray(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff
    ? [...b.subarray(12)].join('.')
    : undefined

async function pcpMap (
  gateway: string, internal: number, external: number, lifetime: number, port = PMP_PORT, nonce = randomBytes(12)
): Promise<Mapping | undefined> {
  const mine = await addressTowards(gateway)
  if (!mine) return undefined
  const msg = Buffer.alloc(60)
  msg[0] = 2 // version
  msg[1] = 1 // MAP
  msg.writeUInt32BE(lifetime, 4)
  v4mapped(mine).copy(msg, 8)
  nonce.copy(msg, 24)
  msg[36] = 6 // TCP
  msg.writeUInt16BE(internal, 40)
  msg.writeUInt16BE(external, 42)
  v4mapped('0.0.0.0').copy(msg, 44)
  const got = await ask(gateway, port, msg, (b) => b.length >= 60 && b[0] === 2 && b[1] === 0x81)
  // (result 0 is yes; anything else, and a router that only knows NAT-PMP, is no)
  if (!got || got[3] !== 0 || !got.subarray(24, 36).equals(nonce)) return undefined
  const given = got.readUInt16BE(42)
  if (lifetime && !given) return undefined
  return {
    how: 'pcp',
    external: given,
    internal,
    publicIp: fromMapped(got.subarray(44, 60)),
    lifetime: got.readUInt32BE(4),
    via: { how: 'pcp', gateway, port, nonce: nonce.toString('hex') },
  }
}

async function pmpMap (
  gateway: string, internal: number, external: number, lifetime: number, port = PMP_PORT
): Promise<Mapping | undefined> {
  const msg = Buffer.alloc(12)
  msg[1] = 2 // map TCP
  msg.writeUInt16BE(internal, 4)
  msg.writeUInt16BE(external, 6)
  msg.writeUInt32BE(lifetime, 8)
  const got = await ask(gateway, port, msg, (b) => b.length >= 16 && b[0] === 0 && b[1] === 130)
  if (!got || got.readUInt16BE(2) !== 0) return undefined
  const given = got.readUInt16BE(10)
  if (lifetime && !given) return undefined
  const addr = await ask(gateway, port, Buffer.from([0, 0]), (b) => b.length >= 12 && b[0] === 0 && b[1] === 128)
  return {
    how: 'nat-pmp',
    external: given,
    internal,
    publicIp: addr && addr.readUInt16BE(2) === 0 ? [...addr.subarray(8, 12)].join('.') : undefined,
    lifetime: got.readUInt32BE(12),
    via: { how: 'nat-pmp', gateway, port },
  }
}

// ---------------------------------------------------------------- UPnP

const SEARCH = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
]
const WAN = /^urn:schemas-upnp-org:service:WAN(IP|PPP)Connection:[12]$/

/** Asks the network who is a router: the addresses of their descriptions */
function findRouters (signal?: AbortSignal, ms = 2500): Promise<string[]> {
  if (signal?.aborted) return Promise.resolve([])
  return new Promise((resolve) => {
    const found = new Set<string>()
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      try { s.close() } catch { /* closed */ }
      resolve([...found].slice(0, MOST_ROUTERS))
    }
    signal?.addEventListener('abort', done)
    s.on('error', done)
    s.on('message', (b, from) => {
      const at = /^location:\s*(\S+)/im.exec(b.toString('latin1'))?.[1]
      // (a description is only ever fetched from whoever answered, on the home network)
      try { if (at && new URL(at).hostname === from.address) found.add(at) } catch { /* not an address */ }
    })
    s.bind(0, () => {
      for (const st of SEARCH) {
        const msg = 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\n'
          + `ST: ${st}\r\n\r\n`
        s.send(msg, 1900, '239.255.255.250', () => undefined)
      }
      timer = setTimeout(done, ms)
    })
  })
}

// (nothing in it that may be read in more ways than one: spaces around the value, matched as such, took a minute
// over a page of nothing but spaces)
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`, 'i').exec(xml)?.[1].trim()
/** Asks a router over http. It stays with that router (`noRedirect`), and is over when its time is up */
const askHttp = async (url: string, init: Pick<FetchOpts, 'method' | 'body' | 'headers'> = {}) => {
  const res = await upstream(url, { ...init, timeout: HTTP_MS, signal: AbortSignal.timeout(HTTP_MS), noRedirect: true })
  return { ok: res.ok, status: res.status, xml: await shortText(res, HTTP_MOST) }
}
const unescape = (v: string) =>
  v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A router's description: where its service for the internet side is asked */
async function wanService (location: string): Promise<{ control: string, service: string } | undefined> {
  const { ok, xml } = await askHttp(location)
  if (!ok) return undefined
  const base = tag(xml, 'URLBase') || location
  for (const part of xml.split(/<service>/i).slice(1)) {
    const service = tag(part, 'serviceType') ?? ''
    const control = tag(part, 'controlURL')
    if (!WAN.test(service) || !control) continue
    const at = new URL(unescape(control), base)
    // (it stays with the router that described itself, whatever the description says)
    if (at.hostname !== new URL(location).hostname || !/^https?:$/.test(at.protocol)) continue
    return { control: at.href, service }
  }
  return undefined
}

class UpnpError extends Error {
  constructor (public code: number, message: string) { super(message) }
}

async function soap (control: string, service: string, action: string, args: Record<string, string | number>) {
  const body = '<?xml version="1.0"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'
    + ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + `<u:${action} xmlns:u="${service}">`
    + Object.entries(args).map(([k, v]) => `<${k}>${escape(String(v))}</${k}>`).join('')
    + `</u:${action}></s:Body></s:Envelope>`
  const { ok, status, xml } = await askHttp(control, {
    method: 'POST',
    body,
    headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${service}#${action}"` },
  })
  if (!ok) throw new UpnpError(Number(tag(xml, 'errorCode')) || status, tag(xml, 'errorDescription') ?? '')
  return xml
}

/** The home's address out there, as the router has it right now */
const externalIp = async (control: string, service: string) => {
  const ip = tag(await soap(control, service, 'GetExternalIPAddress', {}), 'NewExternalIPAddress')
  return ip && net.isIPv4(ip) ? ip : undefined
}

async function upnpMap (
  location: string, internal: number, external: number, lifetime: number
): Promise<Mapping | undefined> {
  const wan = await wanService(location)
  if (!wan) return undefined
  const client = await addressTowards(new URL(location).hostname)
  if (!client) return undefined
  const add = (lease: number) => soap(wan.control, wan.service, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: external,
    NewProtocol: 'TCP',
    NewInternalPort: internal,
    NewInternalClient: client,
    NewEnabled: 1,
    NewPortMappingDescription: 'broadcastr',
    NewLeaseDuration: lease,
  })
  let given = lifetime
  try {
    await add(lifetime)
  } catch (e) {
    // (725: this router only keeps mappings for good, and they are taken away when the server stops)
    if (!(e instanceof UpnpError) || e.code !== 725) throw e
    await add(0)
    given = 0
  }
  return {
    how: 'upnp',
    external,
    internal,
    publicIp: await externalIp(wan.control, wan.service).catch(() => undefined),
    lifetime: given,
    via: { how: 'upnp', ...wan, client },
  }
}

// ---------------------------------------------------------------- all of them

export interface MapOpts {
  /** Where to ask in place of looking (the tests' pretend routers) */
  gateways?: string[]
  pmpPort?: number
  upnp?: string[]
  lifetime?: number
  /** Only that port will do (80, for a certificate): another one a router hands out is given back */
  exact?: boolean
  /** Nobody wants it any more: no further way is tried (one that has worked by then is still told of) */
  signal?: AbortSignal
}

/** Whom to ask by PCP and NAT-PMP: the router this computer goes by, else whatever may be one */
async function gatewaysOf (opts: MapOpts, routers: string[]): Promise<string[]> {
  const known = opts.gateways ?? [await defaultGateway()].filter((x): x is string => !!x)
  return [...new Set([
    ...known,
    ...routers.map((r) => new URL(r).hostname),
    ...(known.length || opts.gateways ? [] : likelyGateways()),
  ])]
}

/**
 * Opens `external` on the router for `internal` on this computer: the first way that works. A router may hand
 * out another port than was asked for (PCP and NAT-PMP do when it is taken); UPnP gives that one or none.
 */
export async function openPort (internal: number, external: number, opts: MapOpts = {}): Promise<Mapping> {
  const lifetime = opts.lifetime ?? LIFETIME
  const tried: string[] = []
  let another = 0
  const routers = opts.upnp ?? await findRouters(opts.signal).catch(() => [])
  const gateways = await gatewaysOf(opts, routers)
  for (const [name, map] of [['PCP', pcpMap], ['NAT-PMP', pmpMap]] as const) {
    opts.signal?.throwIfAborted()
    const got = (await Promise.all(
      gateways.map((g) => map(g, internal, external, lifetime, opts.pmpPort).catch(() => undefined))
    )).find(Boolean)
    if (got && opts.exact && got.external !== external) {
      // (many routers keep the ports below 1024 to themselves, and hand out the next one that is free)
      await closePort(got).catch(() => undefined)
      another = got.external
    } else if (got) return got
    tried.push(name)
  }
  let refused: string | undefined
  for (const r of routers) {
    opts.signal?.throwIfAborted()
    try {
      const got = await upnpMap(r, internal, external, lifetime)
      if (got) return got
    } catch (e) {
      // (718: that port is somebody else's already)
      refused = e instanceof UpnpError && e.code === 718
        ? `the router says port ${external} is already used by another device`
        : e instanceof UpnpError ? `the router refused${e.message ? `: ${e.message}` : ''}`
          : 'the router gave no proper answer'
    }
  }
  tried.push('UPnP')
  throw new NoMapping(
    refused ?? (another
      ? `the router doesn't give out port ${external} (it offered ${another}): many keep the ports below 1024`
      : undefined) ?? (routers.length
      ? "the router doesn't offer to open ports"
      : "the router didn't answer: opening ports by itself (UPnP or NAT-PMP) is turned off on it, or it has none"),
    tried
  )
}

/** Asked again before it runs out, a mapping stays */
export function renewPort (m: Mapping): Promise<Mapping | undefined> {
  const { via } = m
  const life = m.lifetime || LIFETIME
  if (via.how === 'pcp') {
    return pcpMap(via.gateway, m.internal, m.external, life, via.port, Buffer.from(via.nonce, 'hex'))
  }
  if (via.how === 'nat-pmp') return pmpMap(via.gateway, m.internal, m.external, life, via.port)
  if (via.how !== 'upnp') return Promise.resolve(undefined)
  return soap(via.control, via.service, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: m.external,
    NewProtocol: 'TCP',
    NewInternalPort: m.internal,
    NewInternalClient: via.client,
    NewEnabled: 1,
    NewPortMappingDescription: 'broadcastr',
    NewLeaseDuration: m.lifetime,
  }).then(async () => ({ ...m, publicIp: await externalIp(via.control, via.service).catch(() => undefined) }),
    () => undefined)
}

/** Takes a mapping away again (when remote access is turned off, and when the server stops) */
export async function closePort (m: Mapping): Promise<void> {
  const { via } = m
  try {
    if (via.how === 'pcp') {
      await pcpMap(via.gateway, m.internal, 0, 0, via.port, Buffer.from(via.nonce, 'hex'))
    } else if (via.how === 'nat-pmp') {
      await pmpMap(via.gateway, m.internal, 0, 0, via.port)
    } else if (via.how === 'upnp') {
      await soap(via.control, via.service, 'DeletePortMapping', {
        NewRemoteHost: '', NewExternalPort: m.external, NewProtocol: 'TCP',
      })
    }
  } catch { /* gone anyway when it runs out */ }
}

/** The home's address out there, without opening anything: asked of whichever router answers */
export async function publicAddress (opts: MapOpts = {}): Promise<string | undefined> {
  const byPmp = async (g: string) => {
    const fits = (x: Buffer) => x.length >= 12 && x[1] === 128
    const b = await ask(g, opts.pmpPort ?? PMP_PORT, Buffer.from([0, 0]), fits, [250, 500])
    return b && b.readUInt16BE(2) === 0 ? [...b.subarray(8, 12)].join('.') : undefined
  }
  const firstOf = async (gateways: string[]) => (await Promise.all(gateways.map(byPmp))).find(Boolean)
  const quick = await firstOf(await gatewaysOf(opts, []))
  if (quick) return quick
  for (const r of opts.upnp ?? await findRouters(opts.signal).catch(() => [])) {
    if (opts.signal?.aborted) return undefined
    try {
      const wan = await wanService(r)
      const ip = wan && await externalIp(wan.control, wan.service)
      if (ip) return ip
    } catch { /* the next one */ }
  }
  return undefined
}

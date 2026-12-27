// Who is asking: the address a request really comes from when a reverse proxy passed it on, whether that is
// outside the home, and whether it came over https. Much hangs on it (who may sign in without a password, what
// an admin may do, how wrong passwords are counted), so a header is only believed from a proxy that is trusted.
// In doubt it is outside, which by itself refuses nobody: it asks for a password.

import net from 'node:net'
import os from 'node:os'
import type { IncomingMessage } from 'node:http'
import { isPrivateIp, isLoopback } from '../net/fetch'

/** Headers a reverse proxy adds to what it passes on */
const PROXY_HEADERS = [
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-server', 'x-real-ip',
  'cf-connecting-ip', 'forwarded', 'via',
]

export interface Asker {
  /** The device's address (a proxy's own only when it can't be told whose request it passed on) */
  ip: string
  /** Not from the home network: the internet, or a proxy nobody vouched for */
  outside: boolean
  /**
   * It counts as outside, though the address is one of the home's: most likely a device at home that used the
   * outside address. For showing, never to decide by: behind some routers, and in a container, everybody has one.
   */
  homeIp: boolean
  /** It came through a reverse proxy */
  proxied: boolean
  /** The connection to the device is https (ours, or the proxy's) */
  secure: boolean
}

/** A list of addresses and networks as an admin types it: "10.0.0.2, 172.18.0.0/16, fd00::/8" */
export function netsOf (list: string): { nets: net.BlockList, bad: string[] } {
  const nets = new net.BlockList()
  const bad: string[] = []
  for (const raw of String(list ?? '').split(/[\s,;]+/).filter(Boolean)) {
    const [addr, bits] = raw.split('/')
    const kind = net.isIP(addr)
    const prefix = bits === undefined ? undefined : Number(bits)
    const most = kind === 4 ? 32 : 128
    if (!kind || (prefix !== undefined && !(Number.isInteger(prefix) && prefix >= 0 && prefix <= most))) {
      bad.push(raw)
      continue
    }
    const family = kind === 4 ? 'ipv4' : 'ipv6'
    if (prefix === undefined) nets.addAddress(addr, family); else nets.addSubnet(addr, prefix, family)
  }
  return { nets, bad }
}

const within = (nets: net.BlockList, ip: string) => {
  const kind = net.isIP(ip)
  return !!kind && nets.check(ip, kind === 4 ? 'ipv4' : 'ipv6')
}

/** The proxies an admin vouched for (Settings → Remote access); one on this computer always is */
let trusted = new net.BlockList()
export const setTrustedProxies = (list: string) => { trusted = netsOf(list).nets }
const isTrusted = (ip: string) => isLoopback(ip) || within(trusted, ip)

/**
 * The IPv6 networks this computer is on. A device at home has a public IPv6 address, and is at home all the
 * same: it shares the first half of it with the server. (Looked up again every minute: they change.)
 */
let own = new net.BlockList()
let ownAt = 0
const ownNets = () => {
  if (Date.now() - ownAt < 60_000) return own
  ownAt = Date.now()
  own = new net.BlockList()
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv6' || a.internal || isPrivateIp(a.address)) continue
      const bits = Number(a.cidr?.split('/')[1])
      // (never more than a home's worth: a server in a data centre may be given a far larger network)
      own.addSubnet(a.address, Number.isInteger(bits) && bits >= 56 ? bits : 64, 'ipv6')
    }
  }
  return own
}

/** At home: a private address, one a VPN gave, or one on the server's own IPv6 network */
const atHome = (ip: string) => !net.isIP(ip) ? false : isPrivateIp(ip) || within(ownNets(), ip)

const plain = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, '')
/** One address of an X-Forwarded-For list: "1.2.3.4", "1.2.3.4:5678", "[2001:db8::1]:443" */
const oneOf = (raw: string) => {
  let v = raw.trim()
  const boxed = /^\[([^\]]+)\]/.exec(v)
  if (boxed) v = boxed[1]
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(':'))
  v = plain(v)
  return net.isIP(v) ? v : undefined
}
const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name]
  return Array.isArray(v) ? v.join(',') : v ?? ''
}

/**
 * A reverse proxy on the home network that passes requests on and isn't in the list: everything through it is
 * taken for outside until an admin vouches for it, and the settings page says so.
 */
let unknown: { ip: string, at: number } | undefined
export const unknownProxy = () => (unknown && Date.now() - unknown.at < 24 * 3600_000 ? unknown.ip : undefined)

const viaProxy = (req: IncomingMessage) => PROXY_HEADERS.some((h) => req.headers[h])

/** Endings only a home's own network has, or a VPN's (Tailscale), and those of routers sold by the million */
const HOME_ENDINGS = new RegExp('\\.(localhost|local|lan|home|home\\.arpa|internal|intranet|private|localdomain|localnet'
  + '|ts\\.net|fritz\\.box|speedport\\.ip|attlocal\\.net)$')
/** The name an admin's own domain gives this server (Settings → Remote access): it may be used at home as well */
let ownDomain = ''
export const setOwnDomain = (name: string) => { ownDomain = String(name ?? '').trim().toLowerCase() }

/**
 * Does it ask for the server by a name of the home's: an address, a name without a dot (a computer's, a
 * container's), an ending no name on the internet has? Any other name says one of two things: a proxy on this
 * computer that adds no headers of its own, or a page elsewhere whose name was pointed at this server, so that a
 * browser at home lets it read what is here. No name at all is no browser.
 */
function byHomeName (host: string | undefined): boolean {
  if (!host) return true
  const name = host.trim().toLowerCase().replace(/^([^:]*|\[.*\]):\d*$/, '$1').replace(/\.$/, '')
  if (net.isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.')) return true
  return HOME_ENDINGS.test(name) || name === ownDomain || name === os.hostname().toLowerCase()
}

export function whoAsks (req: IncomingMessage): Asker {
  const peer = plain(req.socket.remoteAddress || '')
  const tls = (req.socket as { encrypted?: boolean }).encrypted === true
  // Our own https is the door for outside (remote/remote.ts). Whoever comes in by it is outside, whatever their
  // address: behind some routers, and in a container, the whole internet has the router's own
  if (!viaProxy(req)) {
    const near = atHome(peer)
    const outside = !near || tls || !byHomeName(req.headers.host)
    return { ip: peer, outside, homeIp: outside && near, proxied: false, secure: tls }
  }
  // Headers from somebody nobody vouched for say nothing: a stranger writes them as easily as a proxy. It is
  // taken for the worst case, a proxy that passes the internet on, so nothing is opened by leaving a setting out
  if (!isTrusted(peer)) {
    if (isPrivateIp(peer)) unknown = { ip: peer, at: Date.now() }
    return { ip: peer, outside: true, homeIp: false, proxied: true, secure: tls }
  }
  const secure = tls || header(req, 'x-forwarded-proto').split(',')[0].trim().toLowerCase() === 'https'
  // Each proxy adds the address it heard from at the end, so the last one that is no proxy of ours is the device;
  // anything before it, the device wrote itself
  const chain = header(req, 'x-forwarded-for').split(',').filter((x) => x.trim()).map(oneOf)
  let ip: string | undefined
  for (let i = chain.length - 1; i >= 0; i--) {
    const at = chain[i]
    // (a proxy that wrote something else there is one whose word can't be read)
    if (!at) return { ip: peer, outside: true, homeIp: false, proxied: true, secure }
    ip = at
    if (!isTrusted(at)) break
  }
  ip ??= oneOf(header(req, 'x-real-ip'))
  if (!ip) return { ip: peer, outside: true, homeIp: false, proxied: true, secure }
  // It ends on a proxy: that one heard from nobody else, or (a container's gateway, the end of a tunnel) from
  // everybody by the same address. Nobody knows then who it is, and what they ask for has to say
  if (isTrusted(ip) && ![req.headers.host, header(req, 'x-forwarded-host') || undefined].every(byHomeName)) {
    return { ip, outside: true, homeIp: false, proxied: true, secure }
  }
  // Some proxies say who it is in a header of their own, and pass on an X-Forwarded-For the device wrote itself
  // (nginx, told to set X-Real-IP only): where any of them says it is a stranger, it is one
  if (atHome(ip)) {
    const others = ['x-real-ip', 'cf-connecting-ip'].filter((h) => req.headers[h]).map((h) => oneOf(header(req, h)))
    const strangers = others.filter((x) => !x || !(isTrusted(x) || atHome(x)))
    if (strangers.length) return { ip: strangers[0] ?? peer, outside: true, homeIp: false, proxied: true, secure }
  }
  return { ip, outside: !atHome(ip), homeIp: false, proxied: true, secure }
}

/**
 * What wrong passwords from an address are counted under. A home or a phone has a whole IPv6 network to itself,
 * and counted address by address it would have as many tries as it liked.
 */
export function countedAs (ip: string): string {
  if (net.isIPv6(ip)) {
    const full = ip.toLowerCase().split('%')[0]
    const [head, tail = ''] = full.split('::')
    const first = head.split(':').filter(Boolean)
    const last = tail.split(':').filter(Boolean)
    const groups = full.includes('::')
      ? [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last]
      : first
    return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64'
  }
  return ip
}

// Finding other broadcastr servers on the network, and checking an address somebody typed.

import dgram from 'node:dgram'
import os from 'node:os'
import { net } from 'electron'
import { APP_NAME, DEFAULT_PORT, DISCOVERY_PORT, lanUrls } from './common'

export const hostOf = (u: string) => { try { return new URL(u).host } catch { return u } }

function normalizeUrl (input: string) {
  let s = input.trim().replace(/\/+$/, '')
  if (!s) throw new Error('Type the address of the server.')
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  const u = new URL(s)
  if (u.protocol === 'http:' && !u.port) u.port = String(DEFAULT_PORT)
  return u.origin
}

export async function testServer (input: string) {
  const url = normalizeUrl(input)
  const ctl = AbortSignal.timeout(6000)
  try {
    const r = await net.fetch(url + '/api/status', { signal: ctl })
    const j = await r.json() as { app?: string, version?: string, setup?: boolean, users?: unknown[] }
    if (j.app !== 'broadcastr') throw new Error(`That address answers, but it isn't a ${APP_NAME} server.`)
    return { ok: true, url, version: j.version, setup: !!j.setup, users: j.users?.length ?? 0 }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const error = /abort|timeout|TIMED_OUT|UNREACHABLE|REFUSED|UNSAFE_PORT|NAME_NOT_RESOLVED/i.test(msg)
      ? `No ${APP_NAME} server answered at ${hostOf(url)}. Check the address, and that "Let other devices connect" is on in that server's settings.`
      : msg
    return { ok: false, url, error }
  }
}

/**
 * Asks the local network "is there a broadcastr server here?" and collects the answers. `ownPort` is where this
 * computer's own server listens, if it runs: that one is left out.
 */
export function discover (ownPort?: number): Promise<{ url: string, name: string, version: string }[]> {
  return new Promise((resolve) => {
    const found = new Map<string, { url: string, name: string, version: string }>()
    const sock = dgram.createSocket('udp4')
    const done = () => {
      try { sock.close() } catch {}
      resolve([...found.values()])
    }
    sock.on('error', done)
    sock.on('message', (msg, rinfo) => {
      try {
        const j = JSON.parse(msg.toString()) as { broadcastr?: string, name?: string, port?: number }
        if (!j.broadcastr) return
        // that's us
        if (ownPort && j.port === ownPort && lanUrls(ownPort).some((u) => u.includes(rinfo.address))) return
        const url = `http://${rinfo.address}:${j.port}`
        found.set(url, { url, name: j.name || rinfo.address, version: j.broadcastr })
      } catch {}
    })
    sock.bind(0, () => {
      sock.setBroadcast(true)
      const targets = new Set(['255.255.255.255'])
      for (const a of Object.values(os.networkInterfaces()).flat()) {
        if (!a || a.family !== 'IPv4' || a.internal || !a.netmask) continue
        const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number)
        targets.add(ip.map((o, i) => (o | (~mask[i] & 255))).join('.'))
      }
      const hello = Buffer.from('broadcastr?')
      for (const t of targets) sock.send(hello, DISCOVERY_PORT, t, () => {})
      setTimeout(() => { for (const t of targets) sock.send(hello, DISCOVERY_PORT, t, () => {}) }, 400)
    })
    setTimeout(done, 1600)
  })
}

/**
 * A Mac asks once whether an app may use the local network, the first time the app does. For a server that was when a
 * TV looked for it: the question came up on a computer nobody was looking at, and the TV found nothing. So it is
 * brought up when the app starts. (Apple's own way, TN3179: a UDP socket connected to an address on each network,
 * which sends nothing. And the question every app here asks the network, as a TV's search is answered in that way.)
 */
export function askForNetwork () {
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (!addresses?.some((a) => a.family === 'IPv6' && !a.internal && a.address.startsWith('fe80:'))) continue
    const sock = dgram.createSocket('udp6')
    const done = () => { try { sock.close() } catch {} }
    sock.on('error', done)
    try { sock.connect(9, `fe80::1:2:3:4%${name}`, done) } catch { done() }
  }
  void discover()
}

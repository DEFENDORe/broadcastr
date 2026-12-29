// Which Chromecasts, and TVs with Google Cast in them, are on the home network: asked for the way they all answer to
// (multicast DNS). It is only asked who is there. Nothing connects to one of them before somebody picks it.

import dgram from 'node:dgram'
import { lanAddresses } from '../net/lan'

const SERVICE = '_googlecast._tcp.local'
const GROUP = '224.0.0.251'
const PORT = 5353
/** Answers are waited for this long (ms) */
const WAIT = 3000
/** What a device can do (`ca`): whether it shows a picture. A loudspeaker doesn't. */
const HAS_PICTURE = 1

export interface FoundCast {
  id: string
  name: string
  model: string
  host: string
  port: number
}

const clean = (s: string, n: number) => s.replace(/[\x00-\x1f<>\s]+/g, ' ').trim().slice(0, n)

export function question (): Buffer {
  const labels = SERVICE.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]))
  return Buffer.concat([
    Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels,
    // (a pointer; class IN, with the bit that asks for an answer to us alone)
    Buffer.from([0, 0, 12, 0x80, 1]),
  ])
}

/** A name, which may go on elsewhere in the packet; and where the reader is after it */
function readName (b: Buffer, at: number): { name: string, next: number } {
  const parts: string[] = []
  let next = -1
  for (let hops = 0; hops < 40; hops++) {
    const n = b[at]
    if (n === undefined) throw new Error('cut short')
    if ((n & 0xc0) === 0xc0) {
      if (next < 0) next = at + 2
      at = (n & 0x3f) << 8 | b[at + 1]
      continue
    }
    if (!n) return { name: parts.join('.'), next: next < 0 ? at + 1 : next }
    // (a dot inside a part would read as two of them)
    parts.push(b.toString('utf8', at + 1, at + 1 + n).replace(/\./g, '\u2024'))
    at += 1 + n
  }
  throw new Error('goes round in circles')
}

/** What an answer says there is. `from`: who sent it, for one that leaves out its address. */
export function readAnswer (b: Buffer, from: string): FoundCast[] {
  const names = new Set<string>()
  const services = new Map<string, { port: number, target: string }>()
  const about = new Map<string, Record<string, string>>()
  const addresses = new Map<string, string>()
  try {
    if (!(b[2] & 0x80)) return []
    let at = 12
    for (let q = b.readUInt16BE(4); q > 0; q--) at = readName(b, at).next + 4
    const records = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10)
    for (let i = 0; i < records; i++) {
      const { name, next } = readName(b, at)
      const type = b.readUInt16BE(next)
      const length = b.readUInt16BE(next + 8)
      const data = next + 10
      at = data + length
      if (at > b.length) break
      if (type === 12 && name.toLowerCase() === SERVICE) names.add(readName(b, data).name)
      if (type === 33) services.set(name, { port: b.readUInt16BE(data + 4), target: readName(b, data + 6).name })
      if (type === 1 && length === 4) addresses.set(name, [...b.subarray(data, at)].join('.'))
      if (type === 16) {
        const says: Record<string, string> = {}
        for (let p = data; p < at; p += 1 + b[p]) {
          const [key, ...rest] = b.toString('utf8', p + 1, p + 1 + b[p]).split('=')
          says[key] = rest.join('=')
        }
        about.set(name, says)
      }
    }
  } catch { /* what could be read of it counts */ }
  return [...names].flatMap((name) => {
    const service = services.get(name)
    const says = about.get(name)
    const id = clean(says?.id ?? '', 64)
    if (!service || !says || !/^[\w-]+$/.test(id)) return []
    if (says.ca !== undefined && !(Number(says.ca) & HAS_PICTURE)) return []
    return [{
      id,
      name: clean(says.fn || says.md || 'Chromecast', 60),
      model: clean(says.md ?? '', 60),
      host: addresses.get(service.target) ?? from,
      port: service.port,
    }]
  })
}

/** Asks once, on every network this computer is on */
export function findCasts (found: (d: FoundCast) => void) {
  for (const ip of lanAddresses()) {
    const socket = dgram.createSocket('udp4')
    const done = () => { try { socket.close() } catch { /* it is */ } }
    socket.on('error', done)
    socket.on('message', (m, who) => { for (const d of readAnswer(m, who.address)) found(d) })
    socket.bind(0, ip, () => {
      try {
        socket.setMulticastInterface(ip)
        socket.send(question(), PORT, GROUP, (e) => { if (e) done() })
      } catch { done() }
    })
    setTimeout(done, WAIT).unref?.()
  }
}

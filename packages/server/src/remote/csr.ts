// A certificate request (PKCS#10) for a name or an address, which is what a certificate authority is handed.
// Node makes keys and signs, but writes no requests, and this is the little of ASN.1 that one takes.

import { createSign, type KeyObject } from 'node:crypto'
import net from 'node:net'

const length = (n: number) => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag, ...length(body.length)]), body])
}
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts)
const oid = (dotted: string) => {
  const [a, b, ...rest] = dotted.split('.').map(Number)
  const bytes = [a * 40 + b]
  for (let n of rest) {
    const part = [n & 127]
    while ((n >>= 7)) part.unshift((n & 127) | 128)
    bytes.push(...part)
  }
  return tlv(0x06, Buffer.from(bytes))
}

/** An address as the bytes a certificate has it in: 4 or 16 */
function addressBytes (ip: string): Buffer {
  if (net.isIPv4(ip)) return Buffer.from(ip.split('.').map(Number))
  const [head, tail = ''] = ip.toLowerCase().split('::')
  const groups = (part: string) => part.split(':').filter(Boolean)
  const first = groups(head)
  const last = groups(tail)
  const all = ip.includes('::') ? [...first, ...Array(8 - first.length - last.length).fill('0'), ...last] : first
  const out = Buffer.alloc(16)
  all.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16), i * 2))
  return out
}

/** The request for `names` (host names and addresses), signed with the key the certificate will be for (P-256) */
export function certificateRequest (key: KeyObject, publicKey: KeyObject, names: string[]): Buffer {
  const alt = seq(...names.map((n) => net.isIP(n) ? tlv(0x87, addressBytes(n)) : tlv(0x82, Buffer.from(n, 'ascii'))))
  const extensions = seq(seq(oid('2.5.29.17'), tlv(0x04, alt)))
  const info = seq(
    tlv(0x02, Buffer.from([0])),
    seq(), // (no subject: the names are all in the list above, which is what is looked at)
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa0, seq(oid('1.2.840.113549.1.9.14'), tlv(0x31, extensions)))
  )
  const signature = createSign('sha256').update(info).sign(key)
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), tlv(0x03, Buffer.from([0]), signature))
}

// A pretend router for the tests of remote access: it opens ports when asked over NAT-PMP (and PCP, if told to
// know that), says which address the home has on the internet, and remembers what it was asked.
import dgram from 'node:dgram'

/**
 * `give`: the port it hands out whatever was asked for (or a function that says which). `publicIp`: the home's address, as four numbers.
 * `from`: the lowest port it gives out (asked for one below, it hands out that one), as many routers do.
 */
export async function fakeRouter ({ pcp = false, publicIp = [203, 0, 113, 7], give, from = 0 } = {}) {
  const port = (wanted) => (typeof give === 'function' ? give(wanted) : give) ?? (wanted < from ? from : wanted)
  const asked = []
  let silent = false
  const sock = dgram.createSocket('udp4')
  sock.on('message', (b, from) => {
    if (silent) return
    const reply = (r) => sock.send(r, from.port, from.address)
    if (b[0] === 2) {
      if (!pcp) { reply(Buffer.from([0, 0x81, 0, 1, 0, 0, 0, 0])); return } // (NAT-PMP's "unsupported version")
      const life = b.readUInt32BE(4)
      asked.push({ how: 'pcp', internal: b.readUInt16BE(40), external: b.readUInt16BE(42), life })
      const r = Buffer.from(b)
      r[1] = 0x81
      r[3] = 0
      r.writeUInt16BE(life ? port(b.readUInt16BE(42)) : 0, 42)
      r.fill(0, 44, 54); r[54] = r[55] = 0xff
      Buffer.from(publicIp).copy(r, 56)
      reply(r)
      return
    }
    if (b[1] === 0) { reply(Buffer.from([0, 128, 0, 0, 0, 0, 0, 1, ...publicIp])); return }
    const life = b.readUInt32BE(8)
    asked.push({ how: 'nat-pmp', internal: b.readUInt16BE(4), external: b.readUInt16BE(6), life })
    const r = Buffer.alloc(16)
    r[1] = 130
    r.writeUInt16BE(b.readUInt16BE(4), 8)
    r.writeUInt16BE(life ? port(b.readUInt16BE(6)) : 0, 10)
    r.writeUInt32BE(life, 12)
    reply(r)
  })
  await new Promise((resolve) => sock.bind(0, '127.0.0.1', resolve))
  return {
    port: sock.address().port, asked,
    /** The home gets another address */
    moveTo: (ip) => { publicIp = ip },
    /** From now on it keeps the ports below this one to itself */
    keepsBelow: (n) => { from = n },
    /** It gives no answer (while it starts again, say) */
    quiet: (on) => { silent = on },
    close: () => sock.close(),
  }
}


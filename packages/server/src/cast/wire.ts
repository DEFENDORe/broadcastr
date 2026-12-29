// The words a Chromecast speaks (CASTV2): each message is a small protobuf with a text of JSON in it, and its length
// in front. The few fields there are, are written and read here by hand.

export interface CastMessage {
  from: string
  to: string
  namespace: string
  /** JSON */
  text: string
}

/** Longer than this is no message of a Chromecast (its own limit is 64 KB) */
const LONGEST = 1024 * 1024

const varint = (n: number) => {
  const out: number[] = []
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128) }
  return Buffer.from([...out, n])
}
const textField = (field: number, s: string) => {
  const b = Buffer.from(s)
  return Buffer.concat([Buffer.from([field << 3 | 2]), varint(b.length), b])
}

export function writeMessage (m: CastMessage): Buffer {
  const body = Buffer.concat([
    Buffer.from([1 << 3, 0]), // the version: 2.1.0
    textField(2, m.from),
    textField(3, m.to),
    textField(4, m.namespace),
    Buffer.from([5 << 3, 0]), // it is text
    textField(6, m.text),
  ])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  return Buffer.concat([length, body])
}

function readBody (b: Buffer): CastMessage {
  const m: CastMessage = { from: '', to: '', namespace: '', text: '' }
  let at = 0
  const number = () => {
    let n = 0
    for (let by = 1; ; by *= 128) {
      if (at >= b.length || by > 2 ** 49) throw new Error('not a message')
      const x = b[at++]
      n += (x & 127) * by
      if (x < 128) return n
    }
  }
  while (at < b.length) {
    const tag = number()
    const kind = tag & 7
    if (kind === 0) { number(); continue }
    if (kind !== 2) throw new Error('not a message')
    const length = number()
    if (at + length > b.length) throw new Error('not a message')
    const text = b.toString('utf8', at, at + length)
    at += length
    if (tag >> 3 === 2) m.from = text
    else if (tag >> 3 === 3) m.to = text
    else if (tag >> 3 === 4) m.namespace = text
    else if (tag >> 3 === 6) m.text = text
  }
  return m
}

/** Puts together what comes in pieces. Throws at what is no message: the connection is then of no use. */
export class MessageReader {
  private have: Buffer = Buffer.alloc(0)

  read (piece: Buffer): CastMessage[] {
    this.have = this.have.length ? Buffer.concat([this.have, piece]) : piece
    const out: CastMessage[] = []
    while (this.have.length >= 4) {
      const length = this.have.readUInt32BE(0)
      if (length > LONGEST) throw new Error('not a message')
      if (this.have.length < 4 + length) break
      out.push(readBody(this.have.subarray(4, 4 + length)))
      this.have = this.have.subarray(4 + length)
    }
    return out
  }
}

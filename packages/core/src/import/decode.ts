// Bytes of a playlist or a guide as text. Most are UTF-8, but not all, and what they say of themselves is often
// left out or wrong: read as UTF-8, a guide in Latin-1 has a black diamond for every accent, in its channels' names
// too, which then match nothing. So it goes by the bytes themselves.

/** So many broken letters and not one that is right: it isn't UTF-8 */
const SURE = 24

/** How many letters of more than one byte are right and how many aren't, and where one begins that isn't all here */
function look (b: Uint8Array) {
  let right = 0
  let wrong = 0
  for (let i = 0; i < b.length; i++) {
    const c = b[i]
    if (c < 0x80) continue
    const more = c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : 0
    let n = 0
    while (n < more && (b[i + 1 + n] & 0xc0) === 0x80) n++
    if (more && n < more && i + 1 + n === b.length) return { right, wrong, cut: i }
    if (more && n === more) right++; else wrong++
    i += n
  }
  return { right, wrong, cut: b.length }
}

function decoderFor (label: string): TextDecoder {
  try { return new TextDecoder(label) } catch { return new TextDecoder('windows-1252') }
}

export class Decoder {
  /** What it is read with, once that is known: until then there were only plain letters, or too few others */
  private known?: TextDecoder
  private rest = new Uint8Array(0)
  private begun = false
  private wrong = 0
  /** What it is if it isn't UTF-8 */
  private other = 'windows-1252'

  /** `said`: whether the file says of itself what it is written in, as XML does */
  constructor (private said = false) {}

  /** The next piece as text. Nothing given: that was all. */
  text (piece?: Uint8Array): string {
    if (this.known) return piece ? this.known.decode(piece, { stream: true }) : this.known.decode()
    let bytes = piece ?? new Uint8Array(0)
    if (this.rest.length) {
      const both = new Uint8Array(this.rest.length + bytes.length)
      both.set(this.rest)
      both.set(bytes, this.rest.length)
      bytes = both
      this.rest = new Uint8Array(0)
    }
    if (!this.begun && bytes.length) {
      this.begun = true
      const mark = bytes[0] << 8 | bytes[1]
      if (mark === 0xfffe || mark === 0xfeff) {
        this.known = new TextDecoder(mark === 0xfffe ? 'utf-16le' : 'utf-16be')
        return this.known.decode(bytes, { stream: true })
      }
      const begins = this.said ? new TextDecoder('windows-1252').decode(bytes.subarray(0, 200)) : ''
      const name = /^[^<]*<\?xml[^>]*?encoding\s*=\s*["']([\w.:-]+)/i.exec(begins)?.[1]
      if (name && !/^utf-?\d/i.test(name)) this.other = name
    }
    const { right, wrong, cut } = look(bytes)
    // (one or two that are broken in a UTF-8 file are texts somebody cut in the middle of a letter)
    if (right > wrong) {
      this.known = new TextDecoder()
      return this.known.decode(bytes, { stream: !!piece })
    }
    this.wrong += wrong
    if (this.wrong >= SURE) {
      this.known = decoderFor(this.other)
      return this.known.decode(bytes, { stream: !!piece })
    }
    if (piece) this.rest = bytes.slice(cut)
    return decoderFor(wrong || (!piece && cut < bytes.length) ? this.other : 'utf-8')
      .decode(piece ? bytes.subarray(0, cut) : bytes)
  }
}

// Closed captions as North American television carries them (CEA-608, "line 21"): two bytes with each picture,
// which are letters or commands for a screen of 15 rows and 32 columns. This reads the first caption channel (CC1)
// and says what is on that screen each time it changes. How it looks (colours, italics, where on a row) is left
// out: the words and their lines are what a viewer needs.
//
// Three ways a broadcaster writes them: pop-on (a caption is put together out of sight and shown at once, as
// films have them), roll-up (lines scroll up as they are typed: news, sport), and paint-on (typed straight onto
// the screen).

const ROWS = 15
const COLS = 32

/** The letters that aren't where ASCII has them */
const ODD: Record<number, string> = {
  0x2a: 'á', 0x5c: 'é', 0x5e: 'í', 0x5f: 'ó', 0x60: 'ú', 0x7b: 'ç', 0x7c: '÷', 0x7d: 'Ñ', 0x7e: 'ñ', 0x7f: '█',
}
/** Special characters: 0x11 (or 0x19) with 0x30 to 0x3f */
const SPECIAL = ['®', '°', '½', '¿', '™', '¢', '£', '♪', 'à', ' ', 'è', 'â', 'ê', 'î', 'ô', 'û']
/** The extended sets (0x12 and 0x13 with 0x20 to 0x3f): each stands in for the letter typed before it */
const EXT_A = 'ÁÉÓÚÜü‘¡*\'—©℠•“”ÀÂÇÈÊËëÎÏïÔÙùÛ«»'
const EXT_B = 'ÃãÍÌìÒòÕõ{}\\^_|~ÄäÖöß¥¤│ÅåØø┌┐└┘'
/** Which rows a row command means, by its first byte: the second byte picks one of the two */
const ROW_OF: Record<number, [number, number]> = {
  0x11: [1, 2], 0x12: [3, 4], 0x15: [5, 6], 0x16: [7, 8], 0x17: [9, 10], 0x10: [11, 11], 0x13: [12, 13],
  0x14: [14, 15],
}

type Screen = string[][]
const blank = (): Screen => Array.from({ length: ROWS }, () => [])

export class Cea608 {
  private shown = blank()
  private hidden = blank()
  private mode: 'pop' | 'roll' | 'paint' | 'text' = 'pop'
  private row = ROWS - 1
  private col = 0
  private roll = 2
  /** The last command, which is always sent twice: the second is the same one */
  private last = -1
  /** Commands say which caption channel they are for, and letters go to the one last named */
  private mine = true
  private said = ''

  /** Where letters go just now */
  private get page () { return this.mode === 'pop' ? this.hidden : this.shown }

  private put (ch: string) {
    if (this.mode === 'text') return
    const line = this.page[this.row]
    while (line.length < this.col) line.push(' ')
    line[Math.min(this.col, COLS - 1)] = ch
    if (this.col < COLS - 1) this.col++
  }

  private back () {
    if (this.col > 0) this.col--
    this.page[this.row].length = Math.min(this.page[this.row].length, this.col)
  }

  /** The rows of a roll-up caption move up by one, and the bottom one is empty */
  private rollUp () {
    const top = Math.max(0, this.row - this.roll + 1)
    for (let r = top; r < this.row; r++) this.shown[r] = this.shown[r + 1]
    this.shown[this.row] = []
    // (whatever is above its window isn't part of it)
    for (let r = 0; r < top; r++) this.shown[r] = []
    this.col = 0
  }

  private command (b2: number) {
    switch (b2) {
      case 0x20: this.mode = 'pop'; break
      case 0x21: this.back(); break
      case 0x24: this.page[this.row].length = Math.min(this.page[this.row].length, this.col); break
      case 0x25: case 0x26: case 0x27:
        if (this.mode !== 'roll') { this.shown = blank(); this.hidden = blank(); this.row = ROWS - 1; this.col = 0 }
        this.mode = 'roll'
        this.roll = b2 - 0x23
        break
      case 0x29: this.mode = 'paint'; break
      case 0x2a: case 0x2b: this.mode = 'text'; break
      case 0x2c: this.shown = blank(); break
      case 0x2d: if (this.mode === 'roll') this.rollUp(); break
      case 0x2e: this.hidden = blank(); break
      case 0x2f: [this.shown, this.hidden] = [this.hidden, this.shown]; this.mode = 'pop'; break
    }
  }

  /** What is on the screen, a line for each row that has something */
  private text () {
    return this.shown.map((r) => r.join('').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
  }

  /**
   * The two bytes that came with a picture (of the first field: CC1 and CC2 share it). The screen as it is
   * after them, if they changed it: '' for an empty one. Undefined: nothing to see changed.
   */
  push (first: number, second: number): string | undefined {
    const b1 = first & 0x7f
    const b2 = second & 0x7f
    if (!b1 && !b2) return undefined
    if (b1 >= 0x10 && b1 < 0x20) {
      const code = (b1 << 8) | b2
      // (sent twice, so that one lost to noise does no harm: the second isn't another)
      if (code === this.last) { this.last = -1; return undefined }
      this.last = code
      this.mine = !(b1 & 0x08)
      if (!this.mine) return undefined
      const c1 = b1 & 0xf7
      if (b2 >= 0x40) {
        // A row to write on, and how far in
        const rows = ROW_OF[c1]
        if (rows && this.mode !== 'text') {
          const row = rows[b2 & 0x20 ? 1 : 0] - 1
          if (this.mode === 'roll' && row !== this.row) {
            // (its window moves there with what is in it)
            const from = this.shown
            this.shown = blank()
            for (let i = 0; i < this.roll; i++) {
              if (this.row - i >= 0 && row - i >= 0) this.shown[row - i] = from[this.row - i]
            }
          }
          this.row = row
          this.col = b2 & 0x10 ? ((b2 & 0x0e) >> 1) * 4 : 0
        }
      } else if (c1 === 0x11 && b2 >= 0x30) this.put(SPECIAL[b2 - 0x30])
      // (a change of colour or italics takes the place of a space)
      else if (c1 === 0x11 && b2 >= 0x20) this.put(' ')
      else if ((c1 === 0x12 || c1 === 0x13) && b2 >= 0x20) {
        this.back()
        this.put((c1 === 0x12 ? EXT_A : EXT_B)[b2 - 0x20] ?? ' ')
      } else if (c1 === 0x14 && b2 >= 0x20 && b2 < 0x30) this.command(b2)
      else if (c1 === 0x17 && b2 >= 0x21 && b2 <= 0x23) this.col = Math.min(COLS - 1, this.col + (b2 & 3))
    } else {
      this.last = -1
      if (!this.mine) return undefined
      for (const b of [b1, b2]) if (b >= 0x20) this.put(ODD[b] ?? String.fromCharCode(b))
    }
    const now = this.text()
    if (now === this.said) return undefined
    this.said = now
    return now
  }
}

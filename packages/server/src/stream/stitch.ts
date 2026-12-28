// Makes one unbroken MPEG-TS stream out of what a provider really sends.
//
// Providers drop the connection every so often, send the last seconds again when it is opened anew,
// restart their clock in the middle of a programme, and lose stretches of the broadcast. To a player
// each of those is a hole or a jump in time, and a browser stops at a hole and waits there for ever.
// Here the clock is carried on across all of them, what was already sent is left out, and after a
// break the picture starts again on a keyframe. So a reconnect costs a viewer a skipped moment at
// most, and nothing at all while the player has a few seconds in hand. Recordings, phones and
// outside players read the same stream, so they get the same.
//
// What cannot be carried on is a change of what is inside (another codec, the sound gone or come
// back): `change` then says where in the packets it is, and the tuner marks the place for players to
// start afresh.
//
// Times are in the stream's own units: 90,000 to the second, starting over at 2^33 (every 26.5 hours).

import { SYNC, TS, isAudioCodec, isVideoCodec, parsePmt, type PmtStream } from './ts'

const SEC = 90_000
const WRAP = 2 ** 33
/** A step in a stream's clock within these counts as going on normally */
const BACK = 0.5 * SEC
const AHEAD = 2.5 * SEC
/** After a reconnect: going back less than this is the provider repeating itself, not a new clock */
const REPEAT = 30 * SEC
/** How long (ms) to wait for a keyframe, or for a repeat to end, before taking what there is */
const PATIENCE = 4000
/** Pictures that have been announced but stay away for this long (ms): then the sound goes on without them */
const NO_PICTURE = 8000
/** A clock that begins past this starts over within 13 hours, which players can't follow (see `begin`) */
const LATE = 2 ** 32
/** A picture's worth of time, until the stream has shown its own */
const FRAME = 3600

/** a − b, the short way round */
const diff = (a: number, b: number) => (((a - b) % WRAP) + WRAP * 1.5) % WRAP - WRAP / 2
const wrap = (a: number) => ((a % WRAP) + WRAP) % WRAP

const readTime = (b: Uint8Array, p: number) =>
  ((b[p] >> 1) & 7) * 2 ** 30 + ((b[p + 1] << 22) | ((b[p + 2] >> 1) << 15) | (b[p + 3] << 7) | (b[p + 4] >> 1))
function writeTime (b: Uint8Array, p: number, t: number) {
  b[p] = (b[p] & 0xf1) | (Math.floor(t / 2 ** 30) << 1)
  b[p + 1] = (t >>> 22) & 0xff
  b[p + 2] = (b[p + 2] & 1) | (((t >>> 15) & 0x7f) << 1)
  b[p + 3] = (t >>> 7) & 0xff
  b[p + 4] = (b[p + 4] & 1) | ((t & 0x7f) << 1)
}
const readPcr = (b: Uint8Array, p: number) =>
  b[p] * 2 ** 25 + ((b[p + 1] << 17) | (b[p + 2] << 9) | (b[p + 3] << 1) | (b[p + 4] >> 7))
function writePcr (b: Uint8Array, p: number, t: number) {
  b[p] = Math.floor(t / 2 ** 25)
  b[p + 1] = (t >>> 17) & 0xff
  b[p + 2] = (t >>> 9) & 0xff
  b[p + 3] = (t >>> 1) & 0xff
  b[p + 4] = (b[p + 4] & 0x7f) | ((t & 1) << 7)
}

interface Part {
  kind: 'video' | 'audio'
  /** Its clock as it came in and as it was passed on */
  raw?: number
  out?: number
  /** The usual step between two of its frames */
  step: number
  /** Is what arrives for it passed on right now? */
  pass: boolean
  /** When something of it last came (ms) */
  seen: number
}
interface Count { last?: number, shift: number, renew: boolean }

export class Stitcher {
  private parts = new Map<number, Part>()
  private counts = new Map<number, Count>()
  /** Added to every time; and what was added before the last jump, for stragglers from before it */
  private shift = 0
  private before: number | null = null
  private begun = false
  private pcrOut?: number
  /** Finding the place to carry on from. `repeats`: the provider may be sending again what it has already sent */
  private joining: { since: number, repeats: boolean, from?: number } | null = null
  private pat: Uint8Array | null = null
  private pmtPid = -1
  private pmt: Uint8Array | null = null
  private inside = ''
  /** How often the stream had to be joined up, for the dashboard and the log */
  joins = 0
  /** Set by a `push` that came upon a change of what is inside: from byte `at` of its answer on, it is `streams` */
  change: { at: number, streams: PmtStream[] } | null = null
  /** How much of this push is kept so far, and whether the last of it was the table that leads to the next one */
  private kept = 0
  private patAt = -1

  /** `asItBegins`: what it is given has been through another one of these, and its clock is left as it begins */
  constructor (private now: () => number = Date.now, private asItBegins = false) {}

  /**
   * A new connection to the provider: what comes next may overlap, or have another clock. `fresh`: it does have
   * another clock, and nothing in it has been before.
   */
  reconnected (fresh = false) {
    if ([...this.parts.values()].some((p) => p.out !== undefined)) this.join(!fresh)
  }

  private join (repeats: boolean) {
    this.joining = { since: this.now(), repeats }
    this.joins++
    for (const p of this.parts.values()) {
      p.pass = false
      if (p.out !== undefined) p.seen = this.now()
    }
  }

  /**
   * The first time seen. Every clock starts over after 26 hours, and players take that for a jump back by as much:
   * the picture stops for good. One that is past its half is set back to the beginning, so it is at least 13 hours
   * until then. (Ten seconds are left for what belongs to an earlier time than the first that came.)
   */
  private begin (raw: number) {
    if (this.begun) return
    this.begun = true
    if (raw > LATE && !this.asItBegins) this.shift = 10 * SEC - LATE
  }

  /** Whole packets in, whole packets out (changed in place; some may be left out) */
  push (packets: Uint8Array): Uint8Array {
    this.kept = 0
    this.patAt = -1
    this.change = null
    for (let o = 0; o + TS <= packets.length; o += TS) {
      if (!this.packet(packets, o)) continue
      if (this.kept !== o) packets.copyWithin(this.kept, o, o + TS)
      this.kept += TS
    }
    return this.kept === packets.length ? packets : packets.subarray(0, this.kept)
  }

  /** Deals with the packet at `o`. False: leave it out. */
  private packet (b: Uint8Array, o: number): boolean {
    if (b[o] !== SYNC) return false
    const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2]
    if (pid === 0x1fff) return true
    const begins = !!(b[o + 1] & 0x40)
    const extra = !!(b[o + 3] & 0x20)
    const payload = !!(b[o + 3] & 0x10)
    const body = o + 4 + (extra ? 1 + b[o + 4] : 0)
    if (pid === 0 && begins) { this.pat = b.slice(o, o + TS); this.patAt = this.kept }
    if (pid === 0 && begins && payload) this.readPat(b, body, o)
    else if (pid === this.pmtPid && begins) this.readPmt(b, o)

    const hasPes = begins && payload && body + 19 <= o + TS && b[body] === 0 && b[body + 1] === 0 && b[body + 2] === 1
    const part = this.partOf(pid, hasPes ? b[body + 3] : 0)
    if (part && hasPes && (b[body + 7] & 0x80)) this.frame(part, b, body, extra && b[o + 4] > 0 && !!(b[o + 5] & 0x40))
    if (part && !part.pass) { this.count(pid).renew = true; return false }
    if (extra && b[o + 4] > 0) {
      // (our clock has no breaks: nobody needs to be told of one)
      b[o + 5] &= 0x7f
      if ((b[o + 5] & 0x10) && b[o + 4] >= 7) this.pcr(b, o)
    }
    this.number(pid, b, o, payload)
    return true
  }

  private partOf (pid: number, streamId: number): Part | undefined {
    const have = this.parts.get(pid)
    if (have || this.inside || !streamId) return have
    // No table of contents seen yet: a stream says what it is itself
    const kind = (streamId & 0xf0) === 0xe0 ? 'video' : (streamId & 0xe0) === 0xc0 ? 'audio' : null
    if (!kind) return undefined
    const part: Part = { kind, step: FRAME, pass: !this.joining, seen: this.now() }
    this.parts.set(pid, part)
    return part
  }

  // ---- the clock

  private near (time: number, other: number | undefined) {
    if (other === undefined) return false
    const d = diff(time, other)
    return d >= -BACK && d <= AHEAD
  }

  /** Where what has been passed on ends: the last frame of whichever part got furthest, to its end */
  private end () {
    let end: number | undefined
    for (const p of this.parts.values()) {
      if (p.out === undefined) continue
      const till = wrap(p.out + p.step)
      if (end === undefined || diff(till, end) > 0) end = till
    }
    return end
  }

  /** A frame begins: decide whether it goes on, and at what time */
  private frame (part: Part, b: Uint8Array, pes: number, key: boolean) {
    const both = !!(b[pes + 7] & 0x40)
    const raw = readTime(b, pes + (both ? 14 : 9))
    part.seen = this.now()
    this.begin(raw)
    if (this.joining) this.tryJoin(part, raw, key)
    else if (!part.pass && part.out === undefined) part.pass = true
    if (!this.joining || part.pass) this.follow(part, raw, key)
    if (!part.pass) return
    const shift = this.shiftFor(part, raw)
    const out = wrap(raw + shift)
    if (part.out !== undefined) {
      const d = diff(out, part.out)
      // Time never goes back: after a join, sound from before where the old sound ended has been heard.
      // (One packet of sound holds several frames, so it ends a step after its own time.)
      if (d < (part.raw === undefined ? part.step * 0.9 : 0) && d > -AHEAD) { part.pass = false; return }
      if (d > 0 && d < SEC) part.step = d
    }
    part.raw = raw
    part.out = out
    writeTime(b, pes + 9, wrap(readTime(b, pes + 9) + shift))
    if (both) writeTime(b, pes + 14, out)
  }

  /** The shift that makes this time follow on from the last one: today's, or the one from before the last jump */
  private shiftFor (part: Part, raw: number) {
    if (part.out === undefined || this.before === null || this.near(wrap(raw + this.shift), part.out)) return this.shift
    return this.near(wrap(raw + this.before), part.out) ? this.before : this.shift
  }

  /** In the middle of a connection: does the clock go on? */
  private follow (part: Part, raw: number, key: boolean) {
    if (part.out === undefined) return
    const out = wrap(raw + this.shift)
    if (this.near(out, part.out) || (this.before !== null && this.near(wrap(raw + this.before), part.out))) {
      part.pass = true
      return
    }
    // This one was away for a while, but it is where the others are by now
    for (const other of this.parts.values()) {
      if (other !== part && other.out !== undefined && Math.abs(diff(out, other.out)) < 3 * SEC) {
        part.pass = true
        return
      }
    }
    if (part.kind === 'audio' && this.hasVideo()) {
      // The picture says where things go on from; the sound waits for it to make the same jump
      part.pass = false
      return
    }
    this.join(false)
    this.tryJoin(part, raw, key)
  }

  /** Are there pictures? Some radio channels say so and never send any. */
  private hasVideo () {
    for (const p of this.parts.values()) if (p.kind === 'video' && this.now() - p.seen < NO_PICTURE) return true
    return false
  }

  private tryJoin (part: Part, raw: number, key: boolean) {
    const j = this.joining!
    const late = this.now() - j.since > PATIENCE
    const leads = part.kind === 'video' || !this.hasVideo()
    const since = part.raw === undefined ? undefined : diff(raw, part.raw)
    if (j.repeats && since !== undefined && since > -REPEAT && since <= Math.max(part.step * 3, SEC / 5)) {
      // The same clock as before: what we have already is left out…
      if (since <= 0) { if (!late) return } else if (j.from === undefined) {
        // …and what comes next goes on as if nothing had happened
        if (leads) { this.joining = null; part.pass = true }
        return
      }
    }
    if (!leads) return
    // (a picture that begins between keyframes is a smear until the next one)
    if (part.kind === 'video' && !key && !late) return
    const end = this.end()
    this.before = this.shift
    if (end !== undefined) this.shift = diff(end, raw)
    this.joining = null
    part.pass = true
    // The sound from before this picture has nothing to go with
    for (const p of this.parts.values()) if (p !== part) p.raw = undefined
  }

  private pcr (b: Uint8Array, o: number) {
    const raw = readPcr(b, o + 6)
    this.begin(raw)
    const end = this.end()
    const fits = (t: number) =>
      this.near(t, this.pcrOut) || (end !== undefined && diff(t, end) < SEC && diff(t, end) > -5 * SEC)
    let out = wrap(raw + this.shift)
    if (this.pcrOut !== undefined && !fits(out)) {
      const old = this.before === null ? null : wrap(raw + this.before)
      // A clock mark from a time we haven't placed yet: players do without one for a moment
      if (this.joining || old === null || !fits(old)) { b[o + 5] &= 0xef; return }
      out = old
    }
    this.pcrOut = out
    writePcr(b, o + 6, out)
  }

  // ---- the packet counters: one after the other again after a join, as they came otherwise (a gap
  // in them tells a decoder that something was lost)

  private count (pid: number) {
    let c = this.counts.get(pid)
    if (!c) this.counts.set(pid, c = { shift: 0, renew: false })
    return c
  }

  private number (pid: number, b: Uint8Array, o: number, payload: boolean) {
    const c = this.count(pid)
    const n = b[o + 3] & 15
    if (c.renew && c.last !== undefined) c.shift = (c.last + (payload ? 1 : 0) - n) & 15
    c.renew = false
    c.last = (n + c.shift) & 15
    b[o + 3] = (b[o + 3] & 0xf0) | c.last
  }

  // ---- what is inside

  private readPat (b: Uint8Array, body: number, o: number) {
    const p = body + 1 + b[body]
    if (p + 12 > o + TS || b[p] !== 0) return
    const len = ((b[p + 1] & 0x0f) << 8) | b[p + 2]
    for (let q = p + 8; q + 4 <= Math.min(o + TS, p + 3 + len - 4); q += 4) {
      if ((b[q] << 8 | b[q + 1]) === 0) continue
      this.pmtPid = ((b[q + 2] & 0x1f) << 8) | b[q + 3]
      return
    }
  }

  private readPmt (b: Uint8Array, o: number) {
    if (!this.pat) return
    const same = this.pmt && this.pmt.length === TS && this.pmt.every((v, i) => i === 3 || v === b[o + i])
    if (same) return
    this.pmt = b.slice(o, o + TS)
    const three = new Uint8Array(TS * 3)
    three.set(this.pat)
    three.set(this.pmt, TS)
    three.set(this.pmt, TS * 2)
    const streams = parsePmt(three)
    if (!streams) return
    const wanted = streams.filter((s) => isVideoCodec(s.codec) || isAudioCodec(s.codec))
    const inside = wanted.map((s) => `${s.pid}:${s.codec}`).join(' ')
    if (inside === this.inside || !wanted.length) return
    const first = !this.inside
    this.inside = inside
    const was = this.parts
    this.parts = new Map()
    for (const s of wanted) {
      const kind = isVideoCodec(s.codec) ? 'video' : 'audio'
      const old = was.get(s.pid)
      this.parts.set(s.pid, old?.kind === kind ? old : { kind, step: FRAME, pass: !this.joining, seen: this.now() })
    }
    if (first) return
    // (the clock goes on from where the old ones got to, also when none of them is left)
    const ends = [...was.values()].filter((p) => p.out !== undefined)
    const lead = [...this.parts.values()].find((p) => p.kind === 'video') ?? [...this.parts.values()][0]
    if (lead.out === undefined && ends.length) {
      lead.out = ends.reduce((a, p) => diff(p.out!, a) > 0 ? p.out! : a, ends[0].out!)
    }
    this.join(false)
    // (a player that starts there needs the table before this one too)
    this.change = { at: this.patAt >= 0 && this.patAt === this.kept - TS ? this.patAt : this.kept, streams }
  }
}

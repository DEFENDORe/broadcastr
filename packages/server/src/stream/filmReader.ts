// Reads a provider's film for one player, or for one ffmpeg, over one connection. Some films have all the sound
// behind all the picture, a gigabyte away, and whoever plays one reads both places at the same time. Going to and
// fro for every bit of it, each time with a new connection, such a film stutters, and some providers refuse
// everything for minutes after that. So this reads ahead, as far as memory allows, and goes elsewhere only when
// somebody has nothing left to read there. What is asked for a few seconds later is mostly here by then.

import { setTimeout as sleep } from 'node:timers/promises'
import type { Slot } from '../net/limiter'
import { AGAIN, SILENT, askFilm, type Answer } from './askFilm'
import { keepRead } from './filmKept'
import { LONGEST_PIECE, forgetFilm, keepPiece, knownFilm, noteFilm, pieceFrom } from './filmPieces'

const MB = 1024 * 1024
/** So far ahead of whoever reads (bytes): half a minute of an ordinary film */
const AHEAD = 16 * MB
/**
 * So much is kept behind whoever reads (bytes). What they were handed is not what they have read: megabytes of it
 * are still on the way when they go elsewhere, and they come back to where they had really got to. Measured with
 * ffmpeg on the same computer: 2 to 3 MB back, 94 times out of 94. With 2 MB kept, that place was gone as often
 * as not, and the provider was asked for it again, and for the 16 MB after it that were here already.
 */
const BEHIND = 8 * MB
/** With less than this left somewhere, the connection goes there when it has nothing better to do */
const LOW = 6 * MB
/** Places kept in memory at once: picture, sound, and where somebody was just now */
const PLACES = 3
/** So little further on, it is quicker to read what is in between than to ask for another place */
const NEAR = 1 * MB
/**
 * How long the connection stays with one reader while another waits (ms): shortly at first, as nothing is seen
 * before both the picture and the sound are there, and then long enough to be worth the way. `alone`: nobody reads
 * there just now. They have skipped on, or else they fetch the sound that goes with it and will be back for more in
 * a moment: without this, they would have to come back for it before anything is seen.
 */
const TURN = { first: 1000, later: 5000, alone: 500 }
/** Watching together: so long does whoever keeps in step wait for another place while the other one reads (ms) */
const GUEST_WAITS = 2500
/** Broken off so many times in a row with next to nothing sent: it won't get any further */
const BREAKS = 6
const NEXT_TO_NOTHING = 1_000_000
/** Providers that send a film in portions do so about this far apart (ms) */
const PORTION = 1000
/** A film that comes slower than this (bytes a second), all the time, comes in portions */
const SLOW = 1_500_000
/** So many connections are told of in the log when a film is done */
const STORY = 12
/** Nobody was waiting, and it failed: not to be tried again for nobody right away (ms) */
const LET_IT_BE = 10_000
/**
 * Browsers ask for a film in steps of so many bytes, ffmpeg for exactly where something is. Asked for from the step
 * before it, what ffmpeg has read of a film is of use to the browser that plays it next.
 */
const STEP = 32 * 1024

/** The provider has another film there by now: what was sent of the old one can't be gone on with */
export class AnotherFilm extends Error {}

/** A stretch of the film in memory */
interface Stretch { from: number, to: number, parts: Uint8Array[] }
interface Connection {
  ctrl: AbortController
  body: AsyncIterator<Uint8Array>
  into: Stretch
  /** Since when it has been sending */
  since: number
  /** How far somebody has read what it brings */
  read: number
  began: number
  /** From wanting it to the first of it (ms), the rest after the last connection included */
  waited: number
  /** How long was waited for more of it (ms), in all and at most at once */
  idle: number
  gap: number
  next?: Promise<void>
  /** Since when more of it is waited for */
  asked?: number
  /** All it brought, until that is too much to be remembered */
  kept?: Uint8Array[]
}

/** Somebody reading the film: one request */
class Taker {
  /** Waits for the film to come to where it is */
  waits?: { resolve: () => void, reject: (e: unknown) => void }
  /** Has read something since the connection was last here */
  took = false
  /** Hasn't been given anything yet */
  fresh = true
  /** Since when it waits */
  since = 0
  constructor (public at: number, readonly guest = false) {}
}

export class FilmReader {
  private slot?: Slot
  private connection?: Connection
  private stretches: Stretch[] = []
  private takers = new Set<Taker>()
  private readonly over = new AbortController()
  private news = signal()
  private running = false
  /** How often it went from one place to another since somebody last skipped */
  private moves = 0
  private hungUp = false
  private broke = 0
  private failed = 0
  private asking?: AbortController
  /** What each connection was for, and how it went: for the log, the last few of them */
  private story: string[] = []
  private connections = 0
  private timer?: ReturnType<typeof setTimeout>
  private stillTimer?: ReturnType<typeof setTimeout>

  constructor (
    readonly film: string,
    /** Called when the provider is needed, and only then: the stream to read over. Giving it back is the caller's. */
    private connect: (signal: AbortSignal) => Promise<Slot>,
    /** How long a provider that says it is full is asked again (askFilm.ts) */
    public patience: number[] = [],
  ) {}

  /** Closed: whoever still holds it has to find another */
  get closed () { return this.over.signal.aborted }
  /** It has a connection to the provider, or is asking for one */
  get busy () { return !!this.connection || !!this.asking }

  /**
   * How long the film is, and what kind of file. What is remembered of films (filmPieces.ts) is given up after some
   * hours or when there is too much of it, also of one that plays: without its length nothing more was ever fetched.
   */
  private about?: { size: number, type: string }
  known () {
    const k = knownFilm(this.film)
    if (k) return this.about = k
    if (this.about) noteFilm(this.film, this.about)
    return this.about
  }

  /** Lets go of the provider, and of everything read */
  close () {
    if (this.over.signal.aborted) return
    this.over.abort()
    this.asking?.abort()
    this.hangUp()
    if (this.story.length) {
      const n = this.connections
      this.slot?.note(`sent a film over ${n} connection${n > 1 ? 's' : ''}: ${this.story.join('; ')}`)
    }
    clearTimeout(this.timer)
    clearTimeout(this.stillTimer)
    for (const t of this.takers) t.waits?.reject(this.over.signal.reason)
    this.stretches = []
    this.tell()
  }

  /**
   * Asks for a film nothing is known of. What comes is read on from there (undefined), unless it is something that
   * can't be read from any place: then here is the answer, as it came, for whoever asked.
   */
  async first (range: string, at: number, given: AbortSignal): Promise<Answer | undefined> {
    this.asking?.abort()
    this.hangUp()
    const ctrl = this.asking = new AbortController()
    const giveUp = () => ctrl.abort()
    given.addEventListener('abort', giveUp, { once: true })
    let answer: Answer | undefined
    const asked = Date.now()
    try {
      given.throwIfAborted()
      const came = await this.ask(range, at, ctrl)
      const size = sizeOf(came, at)
      if (!size) return answer = came
      noteFilm(this.film, { size, type: came.got.headers.get('content-type') ?? '' })
      this.begin(came, at, ctrl, asked)
      return undefined
    } finally {
      // (what is passed on as it came is theirs, and over when they are)
      if (!answer) {
        given.removeEventListener('abort', giveUp)
        if (this.asking === ctrl) this.asking = undefined
      }
    }
  }

  /** An answer of `first` has been read, or won't be: the connection it came over is done with */
  done (answer: Answer) {
    this.asking?.abort()
    this.asking = undefined
    this.letGo(answer.body)
  }

  private letGo (body: Answer['body'], lag?: number) {
    void body.return?.().catch(() => undefined)
    this.hungUp = true
    this.slot?.hungUp(lag)
  }

  /** Somebody reads from `at` on, until they `leave`. `guest`: along with the device whose reader this is */
  enter (at: number, guest = false) {
    const t = new Taker(at, guest)
    this.takers.add(t)
    return t
  }

  leave (t: Taker) {
    this.takers.delete(t)
    t.waits?.reject(new DOMException('No longer wanted', 'AbortError'))
    this.tell()
  }

  /** What is in memory of the film from where somebody is, as much as there is in one go */
  have (t: Taker): Uint8Array | undefined { return this.at(t.at) ?? pieceFrom(this.film, t.at) }

  /** They have read so much of it */
  took (t: Taker, bytes: number) {
    t.at += bytes
    t.took = true
    t.fresh = false
    const c = this.connection
    if (c && t.at > c.read && t.at <= c.into.to && t.at >= c.into.from) c.read = t.at
    this.tell()
  }

  /** Is the connection just where somebody goes on reading? */
  feeds (t: Taker) { return this.near(t.at) }

  /** Waits until there is something where they are */
  async more (t: Taker) {
    this.over.signal.throwIfAborted()
    // (it may have come since they last looked, and with enough in hand nothing more does)
    if (this.have(t)) return
    t.since = Date.now()
    const came = new Promise<void>((resolve, reject) => { t.waits = { resolve, reject } })
    if (!this.running) { this.running = true; void this.run() }
    this.tell()
    try { await came } finally { t.waits = undefined }
  }

  // ---------------------------------------------------------------- The one connection, and where it reads

  private async run () {
    while (!this.over.signal.aborted) {
      const news = this.news.came
      const to = this.goal()
      if (to !== undefined) await this.move(to)
      else if (this.connection && !this.enough()) {
        const c = this.connection
        const more = this.read(c)
        if (!this.fellSilent(c)) await Promise.race([more, news])
      }
      else await news
    }
  }

  /**
   * The provider holds the connection and sends nothing, while somebody waits for what it is to bring: that is as
   * good as broken off, and it is asked for the rest. (Whoever asked again from the same place only waited along for
   * the same connection, until Node gave up on it after five minutes.)
   */
  private fellSilent (c: Connection): boolean {
    clearTimeout(this.stillTimer)
    const waits = [...this.takers].filter((t) => t.waits && this.near(t.at)).map((t) => t.since)
    if (!waits.length || !c.asked) return false
    const left = Math.max(c.asked, Math.min(...waits)) + SILENT - Date.now()
    if (left <= 0) { this.brokeOff(c); return true }
    this.stillTimer = setTimeout(() => this.tell(), left)
    return false
  }

  private tell () {
    const { tell } = this.news
    this.news = signal()
    tell()
  }

  /** Where the connection should go now (undefined: it stays, or there is nothing to fetch) */
  private goal (): number | undefined {
    const size = this.known()?.size
    if (!size || this.asking) return undefined
    const c = this.connection
    const takers = [...this.takers]
    let waiting = takers.filter((t) => t.waits && !this.near(t.at))
    // The device that leads comes first: one that keeps in step with it is about to go where that one is, and
    // fetching what it still wants of the old place would take the connection away and back again
    const leads = takers.some((t) => !t.guest && (t.waits || (this.near(t.at) && !this.enough())))
    const held = leads ? waiting.filter((t) => t.guest && Date.now() - t.since < GUEST_WAITS) : []
    if (held.length) {
      waiting = waiting.filter((t) => !held.includes(t))
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.tell(), GUEST_WAITS + 10 - Date.now() + Math.min(...held.map((t) => t.since)))
    }
    if (waiting.length) {
      const to = waiting.find((t) => t.fresh) ?? waiting[0]
      const alone = !takers.some((t) => this.near(t.at))
      if (alone && to.fresh) this.moves = 0
      if (!c) return to.at
      // (what is at the very beginning only says where the rest is)
      const turn = to.fresh && !c.began ? 0
        : alone ? TURN.alone : this.moves > 2 && !to.fresh ? TURN.later : TURN.first
      const left = this.enough() ? 0 : c.since + turn - Date.now()
      if (left <= 0) return to.at
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.tell(), left)
      return undefined
    }
    if ((c && !this.enough()) || Date.now() - this.failed < LET_IT_BE) return undefined
    for (const t of takers) {
      const end = this.reach(t.at)
      if (t.took && !this.near(t.at) && end - t.at < LOW && end < size) return end
    }
    return undefined
  }

  private async move (to: number) {
    this.hangUp()
    const ctrl = this.asking = new AbortController()
    const from = to - to % STEP
    const since = Date.now()
    const came = this.ask(`bytes=${from}-`, from, ctrl).then((a) => this.arrived(a, from, ctrl, since), (e) => {
      if (!ctrl.signal.aborted) this.fail(e)
    }).then(() => true)
    for (;;) {
      const news = this.news.came
      if (await Promise.race([came, news.then(() => false)])) break
      // (skipped on already: the provider isn't asked at all, if that was quick enough. Once it was, hanging up is for
      // somebody who waits elsewhere: ffmpeg, going to and fro between picture and sound, is back in a moment.)
      const takers = [...this.takers]
      const wanted = takers.some((t) => t.at <= to ? this.reach(t.at) >= to : t.at - to <= NEAR)
      const asked = this.slot && !this.slot.rest()
      if (!wanted && !this.connection && (!asked || takers.some((t) => t.waits))) ctrl.abort()
    }
    if (this.asking === ctrl) this.asking = undefined
  }

  private async ask (range: string, at: number, ctrl: AbortController) {
    const stop = () => ctrl.abort()
    this.over.signal.addEventListener('abort', stop, { once: true })
    const { signal } = ctrl
    try {
      this.over.signal.throwIfAborted()
      this.slot ??= await this.connect(signal)
      signal.throwIfAborted()
      const soon = this.slot.soon || this.hungUp
      if (this.broke) await sleep(AGAIN[this.broke - 1], undefined, { signal })
      return await askFilm(this.slot, this.film, { range, at, signal, soon, patience: this.patience })
    } finally { this.over.signal.removeEventListener('abort', stop) }
  }

  private arrived (answer: Answer, from: number, ctrl: AbortController, asked: number) {
    const size = sizeOf(answer, from)
    const known = this.known()
    if (size && size === known?.size) { this.begin(answer, from, ctrl, asked); return }
    // Another file by now: what was said of the old one is no use, whoever reads it has to start again
    this.letGo(answer.body)
    forgetFilm(this.film)
    this.about = undefined
    if (size) noteFilm(this.film, { size, type: answer.got.headers.get('content-type') ?? '' })
    this.stretches = []
    this.fail(new AnotherFilm('The provider has another film there now'))
  }

  private begin (answer: Answer, from: number, ctrl: AbortController, asked: number) {
    const into: Stretch = { from, to: from, parts: [] }
    this.stretches.push(into)
    while (this.stretches.length > PLACES) {
      const idle = this.stretches.findIndex((s) => s !== into && ![...this.takers].some((t) => inside(s, t.at)))
      this.stretches.splice(Math.max(0, idle), 1)
    }
    this.moves++
    this.failed = 0
    const c = this.connection = {
      ctrl, body: answer.body, into, since: Date.now(), read: from, began: from, kept: [] as Uint8Array[],
      waited: Date.now() - asked,
      idle: 0,
      gap: 0,
    }
    for (const t of this.takers) if (this.near(t.at)) t.took = false
    this.add(c, answer.first)
  }

  /** The next bit of it. (One at a time: whoever looks in again meanwhile waits for the same one.) */
  private read (c: Connection) {
    if (c.next) return c.next
    c.asked = Date.now()
    return c.next = c.body.next().catch(() => undefined).then((r) => {
      c.next = undefined
      if (this.connection !== c) return
      this.waitedFor(c)
      if (r && !r.done) { this.add(c, r.value); return }
      this.brokeOff(c)
    })
  }

  /** Nothing more comes over this connection: the end of the film, or it is asked for from there on */
  private brokeOff (c: Connection) {
    const size = this.known()?.size ?? 0
    this.hangUp()
    if (c.into.to >= size) { this.broke = 0; return }
    // (as long as it gets any further)
    this.broke = c.into.to - c.began > NEXT_TO_NOTHING ? 1 : this.broke + 1
    if (this.broke > BREAKS) this.fail(new Error('The provider keeps breaking off'))
  }

  private add (c: Connection, data: Uint8Array) {
    const s = c.into
    // Kept on the disk as it comes (filmKept.ts), also what is fetched ahead of whoever reads: after a pause the
    // connection is gone, and the next half minute of the film is here without the provider, who may still be
    // counting that connection. Nothing more is fetched for this than was anyway.
    const size = this.known()?.size
    if (size) keepRead(this.film, size, s.to, data)
    s.parts.push(data)
    s.to += data.length
    if (c.kept && s.to - c.began > LONGEST_PIECE) c.kept = undefined
    c.kept?.push(data)
    // What everybody here has read makes room for what comes, all but what they may come back for
    while (s.to - s.from > AHEAD + BEHIND && s.from + s.parts[0].length <= c.read) s.from += s.parts.shift()!.length
    for (const t of this.takers) if (t.waits && this.have(t)) t.waits.resolve()
  }

  private waitedFor (c: Connection) {
    if (!c.asked) return
    const ms = Date.now() - c.asked
    c.asked = undefined
    c.idle += ms
    c.gap = Math.max(c.gap, ms)
  }

  /**
   * How long the provider may take to notice that nobody listens any more (ms). One that sends a film little faster
   * than it plays does so in portions, a second apart or so, and notices with the next. Asked for another place before
   * that, it sees two streams at once. Not every network shows the portions: then how slow it was tells. Undefined:
   * it was over too soon to see any of this.
   */
  private lag (c: Connection) {
    const open = Date.now() - c.since
    const slow = c.idle > open * 0.6 && c.into.to - c.began < SLOW * open / 1000
    if (open < PORTION * 1.5) return c.gap > PORTION / 3 ? PORTION : undefined
    return slow || c.gap > PORTION / 3 ? Math.min(3 * PORTION, Math.max(c.gap, slow ? PORTION : 0)) : 0
  }

  private hangUp () {
    const c = this.connection
    if (!c) return
    this.connection = undefined
    this.waitedFor(c)
    const size = this.known()?.size
    // (here it may be read to the end, and the provider still wait for its next portion to be due)
    const lag = size && c.into.to >= size ? undefined : this.lag(c)
    if (c.kept && size) keepPiece(this.film, size, c.began, c.kept)
    this.connections++
    const s = (ms: number) => (ms / 1000).toFixed(1) + ' s'
    const place = size ? (c.began / size * 100).toFixed(1) + '%' : '?'
    const came = ((c.into.to - c.began) / MB).toFixed(1) + ' MB'
    this.story.push(`at ${place} after ${s(c.waited)}, ${came} in ${s(Date.now() - c.since)}`)
    if (this.story.length > STORY) this.story.shift()
    c.ctrl.abort()
    this.letGo(c.body, lag)
  }

  private fail (e: unknown) {
    this.failed = Date.now()
    this.broke = 0
    for (const t of this.takers) t.waits?.reject(e)
  }

  /** Enough in hand for everybody who reads what the connection brings */
  private enough () {
    const c = this.connection!
    let read = c.read
    for (const t of this.takers) if (this.near(t.at)) read = Math.max(read, t.at)
    return c.into.to - read >= AHEAD
  }

  /** The connection brings what comes next there, now or in a moment */
  private near (at: number) {
    const to = this.connection?.into.to
    return to !== undefined && (at > to ? at - to <= NEAR : this.reach(at) >= to)
  }

  private at (at: number): Uint8Array | undefined {
    const s = this.stretches.find((x) => inside(x, at))
    if (!s) return undefined
    let from = s.from
    for (const p of s.parts) {
      if (at < from + p.length) return at === from ? p : p.subarray(at - from)
      from += p.length
    }
    return undefined
  }

  /** How far the film is in memory from some place on, without a gap */
  private reach (at: number) {
    for (;;) {
      const s = this.stretches.find((x) => inside(x, at))
      const to = s ? s.to : at + (pieceFrom(this.film, at)?.length ?? 0)
      if (to === at) return at
      at = to
    }
  }
}

const inside = (s: Stretch, at: number) => at >= s.from && at < s.to

/** How long the film is, where the provider sends just the part it was asked for */
function sizeOf ({ got }: Answer, from: number) {
  const said = /^bytes (\d+)-\d+\/(\d+)$/.exec(got.headers.get('content-range') ?? '')
  return got.status === 206 && Number(said?.[1]) === from ? Number(said?.[2]) : 0
}

function signal () {
  let tell = () => {}
  const came = new Promise<void>((resolve) => { tell = resolve })
  return { came, tell }
}

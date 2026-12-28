// Provider connection slots. Most IPTV accounts allow one or two streams at once, answer an extra
// one with HTTP 458, and keep counting a closed connection for a moment. Every connection the server
// opens to a source goes through here, for every user, so broadcastr never races itself.
//
// Every "how long ago" in here goes by a clock that can't be set (net/passed.ts).

import { passed, passedAt } from './passed'

export interface Slot {
  release: () => void
  readonly sourceId: string
  /** Its source was given from outside the home: nothing but the internet is asked for on it */
  readonly publicOnly?: boolean
  /** Nobody was there when a film was last asked for on it: the other ways of playing it won't do better */
  away?: boolean
  /** What is using it (shown when someone else can't get a connection) */
  readonly label: string
  /** Which of the source's logins it holds: 0 is the source's own, 1 and up its extra logins */
  readonly login: number
  /** Another connection on this login closed moments before: the provider may still count that one, and refuse */
  readonly soon: boolean
  /**
   * A connection on it was hung up on just now, though it isn't given back: another place in a film is next.
   * `lag`: how long the provider may take to notice (ms), going by how it was sending. Left out when there was too
   * little to go by: it will be as the last time, then.
   */
  hungUp: (lag?: number) => void
  /** The provider gave what it was asked for: a connection is open */
  came: () => void
  /** How long until the provider may be asked for the next connection on it (ms) */
  rest: () => number
  /** The provider refused so many times, from `first` on, before it gave what was asked for at `at` (or never did) */
  refused: (times: number, status: number | undefined, first: number, at?: number) => void
  /** Something for the log about what came over it. Never an address. */
  note: (what: string) => void
  /** What the provider said when it was asked to the end a moment ago and still called itself full, if it did */
  full: () => number | undefined
  /** It stayed full some minutes ago, and has given nothing since: asking on and on makes that last */
  wasFull: () => boolean
  /** A stream address of the source, as this slot's login asks for it. Whatever opens the
   *  connection must pass the address through here, or it plays on a login that wasn't counted. */
  url: (address: string) => string
  /** It is used for something else from now on, without having been given back in between */
  rename: (label: string, kind: SlotKind) => void
  /** Something to do when it is given back, before anybody else gets it */
  onRelease: (fn: () => void) => void
}

/**
 * What a slot is for. 'live' slots belong to a tuner people are watching (or recording) and won't
 * free up by themselves; anything else (a movie request, a probe) is short-lived or may be the same
 * player's previous request still closing, so it's worth waiting a moment for.
 */
export type SlotKind = 'live' | 'vod' | 'probe' | 'other'

/** A live channel open on a source (offered to someone who can't get a connection: they can share it) */
export interface BusyChannel { channelId: string, name: string, viewers: number, recording: boolean }

class ConnectionLimitError extends Error {
  status = 409
  code = 'connection_limit'
  constructor (message: string, readonly busy: BusyChannel[]) { super(message) }
}

/** Was this refused for want of a stream? */
export const isNoRoom = (e: unknown) => e instanceof ConnectionLimitError

interface Waiter {
  sourceId: string
  label: string
  kind: SlotKind
  soon: boolean
  resolve: (s: Slot) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  since: number
}
/** `since`: by the computer's clock, as it is only shown */
interface Held { label: string, kind: SlotKind, login: number, since: number }

/** Providers count a closed connection a little longer; a freed slot is held back briefly.
 *  Some need longer than others: when one refuses a connection opened right after another closed,
 *  the wait for that source grows (up to SETTLE_MAX_MS), for a while after the last time that happened. Everybody
 *  who changes channel sits this out: at 1.2 s it was half of what going from catch-up to live took. */
const SETTLE_MS = 600
const SETTLE_MAX_MS = 4000
/**
 * Films are jumped about in, and what is found out about them is kept apart. They do wait as well: a provider that is
 * asked within a tenth of a second of the last connection's end may refuse this one and then every other for minutes,
 * as it takes the two for one stream too many and never notices that they are over. One that needs longer is found out
 * (Slot.refused).
 */
export const REST_MS = 600
/** One refusal makes that pause longer by this much at most: it may have had another reason */
const REST_STEP_MS = 400
/** A pause that was made longer stays so for this long: the refusal may have had another reason */
const PAUSES_KEPT_MS = 900_000
/** A provider that stayed full however often it was asked is left alone for this long, whoever asks */
const FULL_MS = 10_000
/** And for this long it is asked once at a time: so long may it go on counting a stream that is over */
const WAS_FULL_MS = 180_000
/**
 * A channel's provider that says it is full is asked again after so long (ms), the last of these over and over. Often
 * at first, as that is mostly over in a moment. Then seldom: asked every few seconds for minutes, one went on
 * counting a film that had ended for as long as it was asked.
 */
const CHANNEL_AGAIN = [1500, 2500, 4000, 10_000, 20_000, 30_000]
/** Somebody who picks a channel meanwhile waits no longer than this since the last time it was asked (ms) */
const PICKED_MS = 10_000
/** How a provider was sending lately is how it sends, for this long */
const LAG_KEPT_MS = 600_000
/** Waiting longer than this for one of the streams is worth a line in the log (ms) */
const LONG_WAIT_MS = 3000
/** "Right after another closed": within this long of a connection to the source ending */
const RECENT_MS = 15_000

export class ConnectionLimiter {
  /** Set by the server */
  publicOnly: (sourceId: string) => boolean | undefined = () => undefined
  private open = new Map<string, Set<Held>>()
  /** When a connection last closed, per source and login (the provider counts each login by itself) */
  private freedAt = new Map<string, number>()
  private waiting: Waiter[] = []
  /**
   * Called when a slot is needed and none is free: may stop an idle tuner to make room. Returns true if it
   * freed something.
   */
  reclaim: (sourceId: string, forRecording: boolean, label: string) => boolean = () => false
  /** Live channels currently open on a source (set by the tuners) */
  busyChannels: (sourceId: string) => BusyChannel[] = () => []

  /**
   * `configured`: the streams each of a source's logins allows at once, its own login first
   * ([0] = no limit; see streamLimits in core/src/lib/logins.ts).
   * `address`: a stream address of the source rewritten for one of its logins.
   */
  constructor (
    private configured: (sourceId: string) => number[],
    private address: (sourceId: string, login: number, url: string) => string = (_s, _l, url) => url,
  ) {}

  /** Limits found out the hard way (the provider refused one more stream), kept for a few hours */
  private learned = new Map<string, { limit: number, at: number }>()
  learn (sourceId: string, limit: number) {
    if (limit > 0 && !this.configured(sourceId)[0]) this.learned.set(sourceId, { limit, at: passed() })
  }

  /** Streams each login allows: as configured, else (a source told not to limit) what was learned. [0] = no limit. */
  private limits (sourceId: string): number[] {
    const set = this.configured(sourceId)
    if (set[0]) return set
    const l = this.learned.get(sourceId)
    if (!l) return [0]
    if (passed() - l.at > 6 * 3600_000) { this.learned.delete(sourceId); return [0] }
    return [l.limit]
  }

  /** The source's stream limit over all its logins (0 = no limit) */
  limitFor (sourceId: string) { return this.limits(sourceId).reduce((a, b) => a + b, 0) }

  /** Connections open on a source: on all its logins, or on one */
  inUse (sourceId: string, login?: number) {
    const held = this.open.get(sourceId)
    if (!held) return 0
    if (login === undefined) return held.size
    let n = 0
    for (const h of held) if (h.login === login) n++
    return n
  }

  /** The connections open on a source, and since when: one that nobody plays any more shows by its age */
  held (sourceId: string): readonly Held[] { return [...(this.open.get(sourceId) ?? [])] }
  waitingFor (sourceId: string) { return this.waiting.filter((w) => w.sourceId === sourceId).length }

  users (sourceId: string) { return [...(this.open.get(sourceId) ?? [])].map((k) => k.label) }

  /** Pauses found to be too short, per source: for channels and the rest, and (`|film`) for films */
  private pauses = new Map<string, { ms: number, at: number }>()
  private pause (key: string, usual: number) {
    const p = this.pauses.get(key)
    return p && passed() - p.at < PAUSES_KEPT_MS ? p.ms : usual
  }

  /** How long this source needs after a connection closes before the next one is opened */
  settleMs (sourceId: string) { return this.pause(sourceId, SETTLE_MS) }
  private restMs (sourceId: string) { return this.pause(sourceId + '|film', REST_MS) }

  /** Its settings were saved: what was found out about it may not be true of it any more */
  forget (sourceId: string) {
    this.learned.delete(sourceId)
    this.pauses.delete(sourceId)
    this.pauses.delete(sourceId + '|film')
    for (const known of [this.full, this.lags, this.refusals]) {
      for (const key of known.keys()) if (key.slice(0, key.lastIndexOf('|')) === sourceId) known.delete(key)
    }
  }

  /** `soon`: for a film (see REST_MS) */
  private settleLeft (sourceId: string, login: number, soon = false) {
    const t = this.noticed(sourceId + '|' + login)
    const pause = soon ? this.restMs(sourceId) : this.settleMs(sourceId)
    return t ? Math.max(0, pause - (passed() - t)) : 0
  }

  private full = new Map<string, { status: number, at: number }>()

  /** Channels (or programmes of its archive) it refused in a row as it was full, per login: for whichever is next */
  private refusals = new Map<string, { n: number, first: number, at: number }>()

  /**
   * It refused a stream because all its streams are in use. How many times in a row that makes, whatever channel it
   * was: somebody who tries one after another would otherwise start asking often again with each.
   */
  channelRefused (sourceId: string, login: number, status: number) {
    const key = sourceId + '|' + login
    const now = passed()
    const had = this.refusals.get(key)
    const r = had && now - had.at < WAS_FULL_MS ? had : { n: 0, first: now, at: now }
    r.n++
    r.at = now
    this.refusals.set(key, r)
    // (past the usual moment: a film isn't tried in every way there is either, then)
    if (r.n > 3) this.full.set(key, { status, at: now })
    if (r.n === 4) {
      const ended = this.freedAt.get(key)
      const last = ended ? `, ${Math.round((now - ended) / 1000)} s after the last stream here ended` : ''
      this.onNote(sourceId, `goes on saying that its streams are all in use (${status})${last}. Asked less often now`)
    }
    return r.n
  }

  /** How long until it may be asked for a channel again (ms). `picked`: somebody has only just chosen it */
  channelAskIn (sourceId: string, login: number, picked = false) {
    const key = sourceId + '|' + login
    const r = this.refusals.get(key)
    const f = this.full.get(key)
    const at = Math.max(r?.at ?? 0, f?.at ?? 0)
    const now = passed()
    if (now - at >= WAS_FULL_MS) return 0
    const gap = CHANNEL_AGAIN[Math.min(Math.max(r?.n ?? 0, 1), CHANNEL_AGAIN.length) - 1]
    return Math.max(0, at + (picked ? Math.min(gap, PICKED_MS) : gap) - now)
  }

  /** It gave what was asked of it on this login */
  gave (sourceId: string, login: number) { this.notFull(sourceId + '|' + login, sourceId) }

  /** A connection gave what it was asked for: it isn't full any more */
  private notFull (key: string, sourceId: string) {
    this.full.delete(key)
    const r = this.refusals.get(key)
    if (!r) return
    this.refusals.delete(key)
    if (r.n < 2) return
    const s = Math.round((passed() - r.first) / 1000)
    this.onNote(sourceId, `refused a stream ${r.n} times, as its streams were all in use, for ${s} s, then gave it`)
  }

  /** Told what a provider did, where that is worth knowing afterwards: for the log */
  onNote: (sourceId: string, what: string) => void = () => undefined

  /** Connections opened lately, per login. A provider may mind how many there are, not only how soon. */
  private opened = new Map<string, number[]>()
  private count (key: string) {
    const now = passed()
    this.opened.set(key, [...(this.opened.get(key) ?? []).filter((at) => now - at < 60_000), now])
  }

  /** How long the provider takes to notice that a connection is over (ms), per login, and by when it has */
  private lags = new Map<string, { lag: number, at: number, until: number }>()
  private hungUp (key: string, lag?: number) {
    const now = passed()
    const last = this.lags.get(key)
    if (lag === undefined && last && now - last.at < LAG_KEPT_MS) last.until = now + last.lag
    else this.lags.set(key, { lag: lag ?? 0, at: now, until: now + (lag ?? 0) })
    this.freed(key)
  }
  /** A connection has ended: the provider may go on counting it for a while */
  private freed (key: string) {
    this.freedAt.set(key, passed())
    this.ended.set(key, [...this.stillCounted(key), this.noticed(key)!])
  }
  private ended = new Map<string, number[]>()
  /** Those that ended so lately that the provider may still count them: when it will have noticed each */
  private stillCounted (key: string) {
    return (this.ended.get(key) ?? []).filter((t) => passed() - t < SETTLE_MAX_MS)
  }
  private noticed (key: string) {
    const t = this.freedAt.get(key)
    return t && Math.max(t, this.lags.get(key)?.until ?? 0)
  }

  private refused (
    sourceId: string, login: number, times: number, status: number | undefined, firstAsked: number, given?: number
  ) {
    const key = sourceId + '|' + login
    // (whoever asked noted those by the computer's clock)
    const first = passedAt(firstAsked)
    const at = given && passedAt(given)
    const closed = this.freedAt.get(key), noticed = this.noticed(key)
    const needed = at && closed ? at - closed : 0
    if (!at && isLimitStatus(status)) this.full.set(key, { status: status!, at: passed() })
    const rest = this.restMs(sourceId)
    // It was the pause that was too short, then: it did for this one, or the provider took the two for one stream too
    // many and stays full. (Any longer, and it was something else.)
    const enough = at && noticed ? at - noticed : 0
    const tooSoon = at ? enough > rest && enough <= SETTLE_MAX_MS
      : isLimitStatus(status) && !!noticed && first - noticed <= SETTLE_MAX_MS
    if (tooSoon) {
      const ms = Math.min(enough || SETTLE_MAX_MS, rest + REST_STEP_MS)
      this.pauses.set(sourceId + '|film', { ms, at: passed() })
    }
    const how = `refused a film ${times} time${times > 1 ? 's' : ''} (${status ? `it answered ${status}` : 'no answer'})`
    const then = needed && needed < 600_000 ? `, until ${(needed / 1000).toFixed(1)} s after the last connection ended`
      : at ? ', then gave it' : ''
    const before = this.opened.get(key)?.filter((t) => t > first - 60_000 && t < first).length ?? 0
    this.onNote(sourceId, `${how}${then}. Connections in the minute before: ${before}`)
  }

  /** Did a connection on this login close in the last few seconds? */
  recentlyFreed (sourceId: string, login = 0) {
    const t = this.freedAt.get(sourceId + '|' + login)
    return !!t && passed() - t < RECENT_MS
  }

  /** How long ago a connection to this source last closed, on any login (Infinity: none has) */
  quietFor (sourceId: string) {
    let last = -Infinity
    for (const [key, at] of this.freedAt) if (key.slice(0, key.lastIndexOf('|')) === sourceId) last = Math.max(last, at)
    return passed() - last
  }

  /**
   * The provider refused a connection. If one of ours on that login closed moments ago, the provider
   * was still counting it: wait longer after a close from now on. Returns whether that was the case
   * (so the caller knows the refusal is worth retrying). Only for a refusal that says so by its status, or one that
   * was over a moment later: a channel that is simply gone made every channel change slower for an hour. Whether
   * it is worth asking again, `recentlyFreed` says.
   */
  refusedSoonAfterClose (sourceId: string, login = 0) {
    if (!this.recentlyFreed(sourceId, login)) return false
    const now = this.settleMs(sourceId)
    this.pauses.set(sourceId, { ms: Math.min(SETTLE_MAX_MS, now + 800), at: passed() })
    return true
  }

  /**
   * The login to open the next stream with: the first that has a stream to spare and is not still
   * waiting out a closed connection. So a provider with a login per stream changes channel without
   * the pause a single login needs. Undefined: none right now. `soon`: for a film, whose pause is its own.
   * `channel`: for a channel, which needs no pause where there is a stream to spare all the same.
   */
  private freeLogin (sourceId: string, limits: number[], soon = false, channel = false): number | undefined {
    const spare = limits.map((_, i) => i).filter((i) => this.inUse(sourceId, i) < limits[i])
    return spare.find((i) => this.settleLeft(sourceId, i, soon) === 0)
      ?? (channel ? spare.find((i) => this.roomAnyway(sourceId, i, limits[i])) : undefined)
  }

  /**
   * Is there a stream to spare even if the provider still counts every connection that ended lately? The pause is
   * there so that it never sees one too many: with three streams, one of them just closed, it can't. Not where it
   * was found to need a longer pause: that one counts in a way of its own.
   */
  private roomAnyway (sourceId: string, login: number, limit: number) {
    return this.settleMs(sourceId) === SETTLE_MS
      && this.inUse(sourceId, login) + this.stillCounted(sourceId + '|' + login).length < limit
  }

  /** How long until a login with a stream to spare may be used (0: now, or every login is busy) */
  private settleWait (sourceId: string, limits = this.limits(sourceId), soon = false) {
    let wait = Infinity
    for (let i = 0; i < limits.length; i++) {
      if (this.inUse(sourceId, i) < limits[i]) wait = Math.min(wait, this.settleLeft(sourceId, i, soon))
    }
    return wait === Infinity ? 0 : wait
  }

  private take (sourceId: string, login: number, label: string, kind: SlotKind = 'other'): Slot {
    const key: Held = { label, kind, login, since: Date.now() }
    const set = this.open.get(sourceId) ?? new Set()
    set.add(key)
    this.open.set(sourceId, set)
    let released = false
    const ends: (() => void)[] = []
    const id = sourceId + '|' + login
    /** A film's connections are counted one by one; of anything else it is enough to know when it ended */
    let counted = false
    return {
      sourceId,
      get label () { return key.label },
      login,
      publicOnly: this.publicOnly(sourceId),
      rename: (to, what) => { key.label = to; key.kind = what },
      soon: this.recentlyFreed(sourceId, login),
      hungUp: (lag) => { this.hungUp(id, lag) },
      came: () => { counted = true; this.count(id); this.notFull(id, sourceId) },
      note: (what) => { this.onNote(sourceId, what) },
      rest: () => this.limits(sourceId)[0] ? this.settleLeft(sourceId, login, true) : 0,
      refused: (times, status, first, at) => {
        counted = true
        this.refused(sourceId, login, times, status, first, at)
      },
      full: () => {
        const f = this.full.get(id)
        return f && passed() - f.at < FULL_MS ? f.status : undefined
      },
      wasFull: () => passed() - (this.full.get(id)?.at ?? -Infinity) < WAS_FULL_MS,
      url: (address) => this.address(sourceId, login, address),
      onRelease: (fn) => { if (released) fn(); else ends.push(fn) },
      release: () => {
        if (released) return
        released = true
        for (const end of ends) end()
        set.delete(key)
        this.freed(id)
        if (!counted) this.count(id)
        // (who has to wait longer than a film is looked at again by itself then)
        setTimeout(() => this.pump(), this.settleLeft(sourceId, login, true) + 20).unref?.()
      },
    }
  }

  private pump () {
    const before = new Set<string>()
    for (let i = 0; i < this.waiting.length; i++) {
      const w = this.waiting[i]
      const limits = this.limits(w.sourceId)
      // (never past somebody who was here before and waits for the pause to end)
      const first = !before.has(w.sourceId)
      const login = limits[0] ? this.freeLogin(w.sourceId, limits, w.soon && first, w.kind === 'live' && first) : 0
      if (login === undefined) { before.add(w.sourceId); continue }
      this.waiting.splice(i--, 1)
      clearTimeout(w.timer)
      const waited = passed() - w.since
      if (waited > LONG_WAIT_MS) this.onNote(w.sourceId, `had no stream free for ${w.label} for ${(waited / 1000).toFixed(1)} s`)
      w.resolve(this.take(w.sourceId, login, w.label, w.kind))
    }
    // Someone held up only by a pause (which may have grown since they started waiting) is
    // looked at again when it ends
    const pauses = this.waiting.map((w) => this.settleWait(w.sourceId, undefined, w.soon)).filter((ms) => ms > 0)
    clearTimeout(this.again)
    if (pauses.length) { this.again = setTimeout(() => this.pump(), Math.min(...pauses) + 20); this.again.unref?.() }
  }

  private again?: ReturnType<typeof setTimeout>

  /** Is someone waiting who can only be helped by a stream on this source ending? */
  wanted (sourceId: string) {
    return this.waiting.some((w) => w.sourceId === sourceId) && this.inUse(sourceId) >= this.limitFor(sourceId)
  }

  /**
   * Takes one of the source's slots, waiting for one to free up if every login's limit is reached.
   * Before waiting, idle tuners (nobody watching, not recording) are closed to make room.
   * `signal`: whoever asked no longer wants it, and leaves the queue.
   * `soon`: for a film, whose pause after the last connection is its own (REST_MS). A skip that
   * another one follows in that time is never asked of the provider.
   */
  acquire (sourceId: string, label: string, opts: {
    timeout?: number
    recording?: boolean
    kind?: SlotKind
    signal?: AbortSignal
    soon?: boolean
  } = {}): Promise<Slot> {
    if (opts.signal?.aborted) return Promise.reject(new DOMException('No longer wanted', 'AbortError'))
    const limits = this.limits(sourceId)
    const kind = opts.kind ?? 'other'
    if (!limits[0]) return Promise.resolve(this.take(sourceId, 0, label, kind))
    const soon = !!opts.soon
    const first = !this.waiting.some((w) => w.sourceId === sourceId)
    const free = this.freeLogin(sourceId, limits, soon && first, kind === 'live' && first)
    if (free !== undefined) return Promise.resolve(this.take(sourceId, free, label, kind))
    const limit = limits.reduce((a, b) => a + b, 0)
    if (this.inUse(sourceId) >= limit) {
      const freed = this.reclaim(sourceId, !!opts.recording, label)
      // Every slot is a channel someone is watching: nothing will free up soon, so say so right away
      // (recordings still wait, in case a viewer stops)
      const held = [...(this.open.get(sourceId) ?? [])]
      if (!freed && !opts.recording && held.length && held.every((k) => k.kind === 'live')) {
        return Promise.reject(this.limitError(sourceId, limit))
      }
    }
    return new Promise<Slot>((resolve, reject) => {
      const w: Waiter = {
        sourceId,
        label,
        kind,
        soon,
        since: passed(),
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.waiting.indexOf(w)
          if (i >= 0) this.waiting.splice(i, 1)
          const by = this.held(sourceId).map((h) => `${h.label}, for ${Math.round((Date.now() - h.since) / 1000)} s`)
          this.onNote(sourceId, `had no stream for ${label}. In use by: ${by.join('; ') || 'nobody here any more'}`)
          reject(this.limitError(sourceId, limit))
        }, opts.recording ? (opts.timeout ?? 30_000) : Math.min(opts.timeout ?? 6000, 6000)),
      }
      this.waiting.push(w)
      opts.signal?.addEventListener('abort', () => {
        const i = this.waiting.indexOf(w)
        if (i < 0) return
        this.waiting.splice(i, 1)
        clearTimeout(w.timer)
        reject(new DOMException('No longer wanted', 'AbortError'))
      }, { once: true })
      setTimeout(() => this.pump(), this.settleWait(sourceId, limits, soon) + 20).unref?.()
    })
  }

  /** One of the source's slots if there is one this very moment and nobody is waiting for it. Makes no room. */
  takeSpare (sourceId: string, label: string, kind?: SlotKind): Slot | undefined {
    if (this.waiting.some((w) => w.sourceId === sourceId)) return undefined
    const limits = this.limits(sourceId)
    const login = limits[0] ? this.freeLogin(sourceId, limits) : 0
    return login === undefined ? undefined : this.take(sourceId, login, label, kind)
  }

  /**
   * One of the source's slots that nobody wants, waiting only for the provider to forget a connection that closed
   * just now. Never in the queue for one: whoever came next would have to wait until this is done.
   */
  async spare (sourceId: string, label: string, kind: SlotKind, signal: AbortSignal, ms = 6000) {
    for (const until = passed() + ms; !signal.aborted && passed() < until;) {
      const slot = this.takeSpare(sourceId, label, kind)
      if (slot) return slot
      await new Promise((r) => setTimeout(r, 150))
    }
    return undefined
  }

  limitError (sourceId: string, limit = this.limitFor(sourceId) || this.inUse(sourceId)) {
    const busy = this.busyChannels(sourceId)
    const who = this.users(sourceId)
    const msg = `Your provider ${this.configured(sourceId)[0] ? 'allows' : 'seems to allow'} ${limit} stream${limit > 1 ? 's' : ''} at a time and ${limit > 1 ? 'they are all' : 'it is'} in use`
      + (who.length ? ` (${who.join(', ')})` : '') + '.'
      + (busy.length
        ? ' You can watch a channel that is already playing, or stop one first.'
        : ' Stop the other stream or recording and try again.')
    return new ConnectionLimitError(msg, busy)
  }

  /** Waits until a login with a stream to spare is past the pause its last closed connection needs */
  waitSettle (sourceId: string): Promise<void> {
    const ms = this.limitFor(sourceId) ? this.settleWait(sourceId) : 0
    return ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()
  }
}

/** HTTP codes providers use for "too many connections". */
export const isLimitStatus = (status?: number) => status === 458 || status === 429 || status === 509
export const limitBackoff = (attempt: number) => Math.min(6000, 1200 * 2 ** attempt)

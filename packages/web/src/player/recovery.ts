// How the player helps itself: a picture that stands still, a stream that breaks off, a file that won't play here, a
// provider that is full. It tries again, tries another way or another stream, and gives up only when nothing is left.
// (The sums are in files of their own: stall.ts, carryOn.ts, cushion.ts.)
// Tuned on real iPhones, TVs and consoles: change what it does only with those at hand.

import { toast } from '../app/state'
import { api } from '../backend/http'
import { inHand } from './TsPlayback'
import { SeenParts } from './seenParts'
import { StallWatch, type Cure } from './stall'
import { tooMuch } from './keepsUp'
import { convertFirst } from './convertFirst'
import { NEARLY_NOW } from './reach'
import { askAfter, Breaks, ENOUGH, filmFrom, programmeFrom } from './carryOn'
import { laterStart } from '@broadcastr/core/lib/catchup'
import { fmtTime } from '@broadcastr/core/lib/util'
import { playerStore, itemId, sameThing, type PlayItem } from './state'
import type { PlayerController } from './controller'

const set = playerStore.set
const get = playerStore.get

/** A provider that says it is full for a film that was playing is asked again so often, this far apart (ms) */
export const FULL_WAITS = 10
const FULL_WAIT_MS = 30_000
/** After the server couldn't make that smaller picture, it isn't asked for again for this long (ms) */
const CANT_EASE_FOR = 15 * 60_000

export class Recovery {
  constructor (private readonly player: PlayerController) {}

  // ---------------------------------------------------------------- Asking for it again

  /** Sources whose archive goes back less far than they say, as was found out: not asked for what has gone again */
  keepsLess = new Set<string>()
  /** A programme begun later than asked, as its beginning has left the archive: said once it plays */
  begunLater: PlayItem | null = null
  /** The archive hasn't got this from its beginning on, but perhaps the rest of it: true, and that is tried */
  withoutBeginning (detail: string): boolean {
    const it = get().item
    if (it?.kind !== 'catchup' || this.lastGood.item === it) return false
    const from = laterStart(it.channel, it.from)
    if (!from || from > it.programme.stop - 5 * 60_000) return false
    this.report('could not start at its beginning, trying a little later', detail)
    this.begunLater = { ...it, from }
    void this.player.play(this.begunLater, { here: true })
    return true
  }

  /** The channel that was on when an earlier part of it was asked for from the archive */
  cameFrom: PlayItem | null = null

  /** What is on was playing a moment ago (or paused since), from the beginning or after an earlier mishap */
  playedLately () {
    // (nor is the time held against it that it waited for a provider who was full)
    return sameThing(this.lastGood.item, get().item)
      && (this.fullWaits > 0 || askAfter(0, Date.now() - this.lastGood.at, false) !== undefined)
  }

  /** Nothing answered the last time a channel was asked for: not the channel's fault (askAfter) */
  away = false
  /** A channel that was on is asked for until the network is back, unless another provider may have it */
  private waitsForNetwork (it: PlayItem | null): boolean {
    const last = this.lastGood.item
    if (!this.away || it?.kind !== 'live' || last?.kind !== 'live') return false
    const streams = last.channel.variants ?? []
    if (!sameThing(last, it) && !streams.some((v) => v.id === it.channel.id)) return false
    if (streams.some((v) => v.sourceId !== it.channel.sourceId && !this.player.variantTried.has(v.id))) return false
    return askAfter(this.retries, Date.now() - this.lastGood.at, true) !== undefined
  }

  /**
   * What stopped by itself goes on by itself, from where it was: after a moment, and after a longer wait each time
   * that didn't help. `n`: it broke right there, as it did this often before (Breaks), so on a little after it.
   * False: it has had its goes.
   */
  again (n?: number): boolean {
    const it = get().item
    const after = askAfter(this.retries, 0, this.waitsForNetwork(it))
    if (!it || after === undefined || (n ?? 0) > ENOUGH) return false
    const at = this.player.currentSeconds()
    this.wasAt = at === undefined ? undefined : { at, when: Date.now() }
    const wait = n === undefined ? after : 300
    this.retries++
    const broken = !!this.player.video.error
    this.player.resetMedia()
    // (the video has been let go of and says 0:00: that was shown, and remembered as the place to go on from)
    if (broken && at !== undefined) {
      if (it.kind === 'catchup') this.player.catchupBase = at
      else { this.player.placed = false; this.player.startAt = at }
    }
    clearTimeout(this.player.loadTimer)
    clearTimeout(this.retryTimer)
    set({ status: 'buffering', reconnecting: this.retries, error: null, waiting: false })
    const token = this.player.token
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (token !== this.player.token || get().item !== it) return
      // (what was in hand has gone on playing meanwhile)
      const now = this.player.currentSeconds()
      this.goOn(it, at === undefined || now === undefined ? at : Math.max(at, now), n ?? 0)
    }, wait)
    return true
  }

  goOn (it: PlayItem, at: number | undefined, n: number) {
    if (it.kind === 'live' || at === undefined) void this.player.play(it, { auto: true, force: this.forced })
    else if (it.kind !== 'catchup') void this.player.play(it, { at: filmFrom(at, n), auto: true, force: this.forced })
    else {
      const { programme } = it
      const from = programmeFrom(programme, programme.start + at * 1000, n)
      if (programme.stop > Date.now() && from > Date.now() - NEARLY_NOW) this.player.toLive()
      else if (from >= programme.stop) {
        // (it was "getting it going again": over, it says so, not that for ever)
        set({ status: 'paused', reconnecting: 0 })
        this.player.onEnded()
      } else void this.player.play({ ...it, from }, { auto: true })
    }
  }

  /**
   * `passing`: it may be over in a moment, so something that was playing is worth asking for again. `away`: nothing
   * answered at all.
   */
  fail (message: string, detail = message, passing = true, away = false) {
    const it = get().item
    this.away = away
    // The smaller picture was our idea, and the server can't make it now: the full one, jerky or not. For a
    // while, not for good: a TV app's page lives for days, and what failed may have been the channel. And not
    // when nothing answered at all, which says nothing of what the server can make.
    if (it && this.player.easing.eased && !away) {
      this.report('no smaller picture', detail)
      this.player.easing.eased = false
      this.player.easing.cantEase = Date.now() + CANT_EASE_FOR
      tooMuch.drop(itemId(it))
      const at = it.kind === 'live' ? undefined : this.player.currentSeconds()
      void this.player.play(it, { quality: '', auto: true, at, here: true })
      return
    }
    const played = this.playedLately()
    this.report('failed', detail)
    // Going back in a channel that plays must not end with nothing playing
    if (it?.kind === 'catchup' && this.cameFrom && !played) {
      toast(`${message} Back to live.`, 'error')
      void this.player.play(this.cameFrom, { here: true })
      return
    }
    // What was playing a moment ago is worth another go, and another after a longer wait: a provider that
    // hung up, or a network that went, is usually back within a minute. Nobody should have to press anything.
    if (passing && (played || this.waitsForNetwork(it)) && this.again()) return
    if (it?.kind === 'live' && (it.channel.variants?.length ?? 0) > 1) {
      this.player.variantTried.add(it.channel.id)
      const next = it.channel.variants!.find((v) => !this.player.variantTried.has(v.id))
      if (next) {
        toast(`${it.channel.quality && it.channel.quality !== 'Default' ? it.channel.quality : 'This stream'} isn't working, trying ${next.quality && next.quality !== 'Default' ? next.quality : 'another stream'}…`)
        this.retries = 0
        this.player.playVariant(next, true)
        return
      }
    }
    clearTimeout(this.player.loadTimer)
    // (nobody watches an error: the provider's stream is let go of)
    void this.player.remote?.close()
    set({ status: 'error', error: message, waiting: false })
  }

  // ---------------------------------------------------------------- Is the picture moving?

  // Keeping it going. Whatever goes wrong, the player tries the next thing by itself; the person only
  // hears about it when there is nothing left to try. What happened goes into the server's log.
  stall = new StallWatch()
  /** What was last seen playing properly, when, and which way (playMode) */
  private lastGood: { item: PlayItem | null, at: number, since: number, how: string } = {
    item: null, at: 0, since: 0, how: '',
  }
  /** Goes at something that stopped, since it last played well */
  retries = 0
  /** Where it stopped before */
  breaks = new Breaks()
  /** Set while it waits to be asked for again */
  retryTimer: ReturnType<typeof setTimeout> | undefined
  /** When this was last looked at: a computer or a phone that slept didn't look */
  private looked = Date.now()

  /** Is the picture moving when it should be? If not: what can be done about it, gentlest first */
  keepGoing () {
    const s = get()
    const v = this.player.video
    const now = performance.now()
    // Time it was paused or asleep isn't held against it: it was playing until then
    const slept = Date.now() - this.looked
    this.looked = Date.now()
    if (slept > 5000) this.lastGood.at += slept
    if (s.status === 'paused' && this.lastGood.item === s.item) {
      this.lastGood.at = this.lastGood.since = Date.now()
    }
    if (!v.paused && v.readyState >= 3 && s.status === 'playing') {
      const going = this.lastGood.item === s.item && Date.now() - this.lastGood.at < 2000
      if (this.begunLater) {
        if (this.begunLater === s.item && s.item.kind === 'catchup') {
          this.keepsLess.add(s.item.channel.sourceId)
          toast(`Your provider no longer has the beginning. Playing from ${fmtTime(s.item.from)}.`)
        }
        this.begunLater = null
      }
      this.lastGood = {
        item: s.item, at: Date.now(), since: going ? this.lastGood.since : Date.now(), how: s.playMode,
      }
      // Twenty seconds without a hitch: whatever it was is over, and the next thing gets all its goes
      if (Date.now() - this.lastGood.since > 20_000) {
        this.retries = 0
        this.fullWaits = 0
        this.player.easing.eased = false
        this.player.variantTried.clear()
      }
    }
    const ranges: [number, number][] = []
    for (let i = 0; i < v.buffered.length; i++) ranges.push([v.buffered.start(i), v.buffered.end(i)])
    if (s.stillsOfSeen && s.status === 'playing') {
      const at = this.player.currentSeconds()
      if (at !== undefined) this.seen.add(at - 1, at + Math.max(1, inHand(v)))
    }
    if (v.currentTime !== this.moved.time) this.moved = { time: v.currentTime, at: Date.now(), ...this.decoded() }
    const started = s.status !== 'error' && (this.lastGood.item === s.item || ranges.length > 0)
    // (stuck, as against busy: it says it has nothing to show, and has decoded nothing since it stopped. Only
    // where the browser counts what it decodes at all.)
    const done = this.decoded()
    const dead = v.readyState < 3 && this.moved.pictures > 0
      && done.pictures === this.moved.pictures && done.sound === this.moved.sound
    const cure = this.stall.look({
      now,
      time: v.currentTime,
      running: started && !v.paused && !v.seeking && !v.ended && !this.filling,
      ranges,
      more: this.moreToHave(),
      dead,
    })
    if (cure) this.apply(cure)
    else this.player.easing.easeIfNeeded(now)
  }

  private moreToHave () {
    if (this.player.ts && this.player.source) {
      const rate = this.player.remote?.bitrate || 500_000
      // The server has gone on for a good while since what is on screen, so it isn't the provider
      return this.player.source.total - this.player.source.offsetAt(this.player.ts.playheadTime) > rate * 4
    }
    // A file is there to be had, but a disk that has to wake up, or a conversion getting going, takes its time
    return !get().live && this.stall.still(performance.now()) > 18_000
  }

  /** When it was last paused, and when play was pressed after that: how long it took to go on is worth knowing */
  pausedAt = 0
  resumed = 0
  wentOn () {
    const took = Date.now() - this.resumed
    if (this.resumed && this.pausedAt && took > 4000 && took < 600_000) {
      const pause = Math.round((this.resumed - this.pausedAt) / 1000)
      this.report('was slow to go on', `${(took / 1000).toFixed(1)} s, after a pause of ${pause} s`)
    }
    this.resumed = 0
  }

  /** The parts of a provider's film that have been read here: of those there are pictures (seenParts.ts) */
  readonly seen = new SeenParts()

  /** When the browser last said it was waiting; and what it had decoded when the picture last moved */
  saidWaiting = 0
  private moved = { time: -1, at: 0, pictures: 0, sound: 0 }
  private decoded () {
    const v = this.player.video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }
    // (asked twice a second on every kind of device: none of it may be taken for granted)
    return { pictures: v.getVideoPlaybackQuality?.()?.totalVideoFrames ?? 0, sound: v.webkitAudioDecodedByteCount ?? 0 }
  }

  /**
   * What the browser was doing while the picture stood still, for the log: a picture that stands still with
   * seconds in hand is the browser's own doing, and which of the two it has stopped decoding says where it is stuck.
   */
  private standing () {
    const v = this.player.video
    const now = this.decoded()
    const said = this.saidWaiting > this.moved.at
      ? `, it said it was waiting ${((Date.now() - this.saidWaiting) / 1000).toFixed(1)} s ago`
      : ''
    // (what it has, the first few stretches of it; and whether this has played at all yet)
    const has: string[] = []
    for (let i = 0; i < Math.min(3, v.buffered.length); i++) {
      has.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`)
    }
    const begun = this.lastGood.item === get().item ? '' : ', not played yet'
    return `${inHand(v).toFixed(1)} s in hand of ${has.join(' ') || 'nothing'}, ready ${v.readyState}${said}${begun}, `
      + `decoded since it stopped: ${now.pictures - this.moved.pictures} pictures, `
      + `${Math.round((now.sound - this.moved.sound) / 1000)} kB of sound`
  }

  private apply (cure: Cure) {
    const v = this.player.video
    const s = get()
    if (cure.do === 'jump') {
      const how = `at ${v.currentTime.toFixed(1)}, went on at ${cure.to.toFixed(1)}`
      this.report('stood still', `${how} (${this.standing()})`)
      v.currentTime = cure.to
      return
    }
    const at = this.player.currentSeconds() ?? 0
    const n = s.live ? 0 : this.breaks.count(at)
    this.report('stood still', `started again (${this.player.ts || s.live ? cure.tries : n + 1})`)
    if (this.player.ts && this.player.source) {
      // Live, or nearly: back to live. Someone further back stays there, a little further on.
      const src = this.player.remote
      const near = src && s.liveEdge - s.position < 30_000
      const on = this.player.source.offsetAt(this.player.ts.playheadTime + 1000 * (2 * cure.tries - 1))
      if (cure.tries > 3 && src && s.item) { void this.player.play(s.item, { auto: true }); return }
      this.player.resetMedia()
      if (near) this.player.startLive(src); else void this.player.startTs(on)
    } else if (n > 0 && this.player.plan?.type === 'direct') this.instead(at, 'the player got stuck in it')
    else if (!this.again(s.live ? undefined : n)) {
      this.fail('It stops here every time, and going on a little further did not help.', 'stuck for good', false)
    }
  }

  // Live: filling up. A stream that arrives exactly as fast as it plays never gets a second in
  // hand again once it has run dry: it stutters at every breath the network takes. So then it holds
  // still for a moment, once, and goes on with something to spare.
  filling = false
  reserve = 1.5
  /** When filling up last came to nothing: then it isn't a breath of the network, and StallWatch has to look */
  private unfilled = -Infinity
  ranDry () {
    const ts = this.player.ts
    if (
      !ts
      || Date.now() - this.unfilled < 20_000
      || !this.player.source?.live
      || this.filling
      || this.player.video.seeking
      || this.lastGood.item !== get().item
      || ts.bufferedAhead() > 0.5
    ) {
      return
    }
    const token = this.player.token
    const until = Date.now() + 12_000
    this.filling = true
    this.player.video.pause()
    set({ status: 'buffering' })
    const look = () => {
      if (token !== this.player.token || !this.filling) return
      const restarted = this.player.ts !== ts
      if (restarted || ts.bufferedAhead() >= this.reserve || Date.now() > until) {
        this.filling = false
        if (!restarted && ts.bufferedAhead() < this.reserve) this.unfilled = Date.now()
        // (a stream that keeps running dry gets more in hand each time)
        this.reserve = Math.min(5, this.reserve + 0.75)
        if (!restarted) void this.player.safePlay()
        return
      }
      setTimeout(look, 100)
    }
    look()
  }

  // ---------------------------------------------------------------- Another way of playing it

  /** Ways of playing the current file that did not work */
  tried = new Set<string>()
  forced: 'remux' | 'transcode' | undefined
  /** Channels whose catch-up has a picture this device can't show: converted straight away from then on */
  unshown = new Set<string>()

  /** The browser gave up on a file. True when there is another way, and it is being tried. */
  anotherWay (code: number, detail: string): boolean {
    const s = get()
    const p = this.player.plan
    if (!s.item || s.live) return false
    // (catch-up as it is: the player library says what is wrong with it. An iPhone only says it can't decode it.)
    if (p?.type !== 'direct' && p?.type !== 'stream' && !(s.item.kind === 'catchup' && code === 3)) return false
    // The connection broke (it is the network, or it was playing this very way): the same again, from here
    if (code === 2 || (code === 4 && this.playedLately() && this.lastGood.how === s.playMode)) {
      this.report('lost the connection', detail)
      if (this.again()) return true
    }
    return this.instead(this.player.currentSeconds(), detail || `error ${code}`)
  }

  /**
   * Plays the same file another way: repackaged by the server, and if that won't do, converted. False when all
   * have been tried.
   */
  instead (at: number | undefined, why: string): boolean {
    const s = get()
    const p = this.player.plan
    if (!s.item || s.live) return false
    const now = p?.type === 'stream' ? p.mode : 'direct'
    this.tried.add(now)
    // (what was asked for isn't always what the server found possible)
    if (this.forced) this.tried.add(this.forced)
    // (a recording or catch-up is repackaged already, as far as that is any help)
    const ways = s.item.kind === 'movie' || s.item.kind === 'episode'
      ? ['remux', 'transcode'] as const : ['transcode'] as const
    const next = ways.find((m) => !this.tried.has(m))
    this.report(
      `could not play it ${now === 'direct' ? 'as it is' : now === 'remux' ? 'repackaged' : 'converted'}`,
      why
    )
    if (!next) return false
    this.forced = next
    if (s.item.kind === 'catchup') {
      this.unshown.add(s.item.channel.id)
      this.goOn(s.item, at, 0)
    } else void this.player.play(s.item, { at, auto: true, force: next, audio: s.audioTrack })
    return true
  }

  /** Where a jump in a file was meant to go */
  wanted = -1
  /** A jump has been made. A file without an index can only be played from where it is: then the server does it. */
  landed () {
    const to = this.wanted
    this.wanted = -1
    if (to < 0 || this.player.plan?.type !== 'direct' || Math.abs(this.player.video.currentTime - to) < 15) return
    this.instead(to, 'it cannot be jumped in')
  }

  /**
   * A conversion that breaks off looks like the end of the film. When there should be a good deal more,
   * it goes on from there: true. When it breaks off again and again there is no more to be had, and that is said:
   * it isn't over, and what comes after it isn't to begin.
   */
  private brokeOff (): boolean {
    const s = get()
    if (!s.item || s.live || s.item.kind === 'catchup') return false
    if (this.player.plan?.type !== 'stream' && this.player.plan?.type !== 'direct') return false
    const at = this.player.currentSeconds()
    if (at === undefined) return false
    // A recording still being made has more to it by now: on from there, once there is a little
    if (this.player.plan.type === 'stream' && this.player.plan.inProgress) {
      const item = s.item
      const token = this.player.token
      set({ status: 'buffering' })
      this.retryTimer = setTimeout(() => {
        if (token === this.player.token) void this.player.play(item, { at, auto: true, force: this.forced })
      }, 6000)
      return true
    }
    const whole = 'duration' in this.player.plan ? this.player.plan.duration ?? 0 : 0
    if (whole < 60 || at > whole - Math.max(20, whole * 0.02)) return false
    const n = this.breaks.count(at)
    if (n > 2) {
      const it = s.item.kind === 'recording' ? 'recording' : 'film'
      this.fail(`This ${it} stops here, before its end. Trying again later may help.`, 'it breaks off here', false)
      return true
    }
    this.report('broke off', `at ${Math.round(at)} of ${Math.round(whole)} s`)
    return this.again(n)
  }

  /**
   * What the archive sends of a programme that is still on ends where it was when it was asked for. There is more
   * of it by now: on from there, or live once that is where it has got to. The same when a provider hangs up in
   * the middle of a programme. True: it goes on.
   */
  private archiveEnded (): boolean {
    const it = get().item
    if (it?.kind !== 'catchup') return false
    const { start, stop } = it.programme
    const at = start + (this.player.catchupBase + this.player.video.currentTime) * 1000
    const now = Date.now()
    if (at > stop - 90_000) return false
    // (hardly anything came: asking again brings no more)
    const little = at - it.from < 90_000
    if (stop > now && (little || at > now - 2 * NEARLY_NOW)) { this.player.toLive(); return true }
    this.report('broke off', `at ${Math.round((at - start) / 1000)} of ${Math.round((stop - start) / 1000)} s`)
    return this.again(this.breaks.count((at - start) / 1000))
  }

  /** Something stopped by itself: is it over, or does it go on? */
  goesOn () { return this.brokeOff() || this.archiveEnded() }

  // ---------------------------------------------------------------- The log, and a provider that is full

  reported = new Map<string, number>()
  /**
   * Tells the server what went wrong here, for its log: it is the only way to find out why a TV stuttered last
   * night
   */
  report (what: string, detail: string) {
    const s = get()
    if (!s.item) return
    const now = Date.now()
    if (now - (this.reported.get(what) ?? 0) < 10_000) return
    this.reported.set(what, now)
    const token = this.player.token
    console.warn('Playback:', what, detail)
    const body = {
      what,
      detail: detail.slice(0, 300),
      kind: s.item.kind,
      id: itemId(s.item),
      at: Math.round(s.live ? (s.position - s.liveEdge) / 1000 : s.position),
      how: s.playMode,
    }
    void api<{ why?: string, full?: boolean, final?: boolean, counting?: boolean }>('/api/play/problem', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      quiet: true,
    }).then((r) => {
      if (!r?.why || get().item !== s.item) return
      // No other way of playing it will do better (the file is gone, its media server is off): whatever is being
      // tried by now is given up, and the reason shown. Left to itself it went through every way first.
      if (r.final && get().status !== 'error') {
        this.player.token++
        clearTimeout(this.player.loadTimer)
        clearTimeout(this.retryTimer)
        this.player.teardownHere()
        set({ status: 'error', error: r.why, busy: [], reconnecting: 0, waiting: false })
        return
      }
      if (token !== this.player.token) return
      // The provider still counts a stream that ended: a film that was only just picked waits for that as well
      if (r.counting && get().status === 'error' && s.item && this.waitsForRoom(s.item, true)) return
      // Given up: the server may know better why than the browser does
      if (get().status === 'error') set({ error: r.why })
      // About to be asked for again, and the provider is full: asking on and on would only make that last
      // (unless it plays again by now, or somebody paused it: the answer comes late)
      else if (r.full && get().status !== 'playing' && get().status !== 'paused') {
        clearTimeout(this.retryTimer)
        if (!s.item || !this.waitsForRoom(s.item, r.counting)) this.fail(r.why, r.why, false)
      }
    }).catch(() => undefined)
  }

  /** How often the provider was full for the film that plays, since it last played well */
  fullWaits = 0
  /** Where it was when it was last about to be asked for again: once the video is let go of, it no longer says */
  private wasAt: { at: number, when: number } | undefined
  /**
   * A film that was playing, and its provider says it is full: it still counts the stream that ended when the
   * film was paused or skipped in, and lets go of it within minutes. It is asked again every half minute, without
   * anybody pressing anything, and the player says that it waits. One that never played only where the provider
   * still `counts` a stream that is over: somebody here may have it for hours. False: the reason is shown.
   */
  private waitsForRoom (it: PlayItem, counts = false): boolean {
    const film = it.kind === 'movie' || it.kind === 'episode'
    if (!film || this.fullWaits >= FULL_WAITS || (!counts && this.lastGood.item !== it)) return false
    this.fullWaits++
    // (one that never played was refused in every way there is of playing it, which says nothing about them)
    if (this.lastGood.item !== it && !convertFirst(itemId(it))) {
      this.tried.clear()
      this.forced = undefined
    }
    const at = this.wasAt && Date.now() - this.wasAt.when < 60_000 ? this.wasAt.at : this.player.currentSeconds()
    const token = this.player.token
    clearTimeout(this.player.loadTimer)
    set({ status: 'buffering', waiting: true, error: null, reconnecting: 0 })
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (token === this.player.token && get().item === it) this.goOn(it, at, 0)
    }, FULL_WAIT_MS)
    return true
  }
}

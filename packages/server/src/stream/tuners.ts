// Keeps one Tuner per channel (and quality profile), shares it between everyone watching or
// recording, and makes room under the provider's connection limit.

import { mustBePublic } from '../net/fetch'
import { randomBytes } from 'node:crypto'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Channel, TunerInfo } from '@broadcastr/core/types'
import type { App } from '../app'
import { Tuner, type TunerOptions } from './tuner'
import { HttpTsInput, FfmpegInput, DerivedInput, type Input } from './inputs'
import { liveUrl, kindOf } from './urls'
import { hasRoom } from '../import/xtream'
import { HttpError } from '../http/router'
import type { Slot } from '../net/limiter'
import { countRunning } from './ffmpeg'

interface OpenOptions {
  recording?: boolean
  label?: string
  /** Aborted when whoever asked no longer wants it */
  signal?: AbortSignal
}
/** What someone is watching over a provider connection */
export interface Watched {
  kind: 'live' | 'vod' | 'catchup'
  title: string
  users: string[]
  channelId?: string
  itemId?: string
  sourceId: string
}
/** Movies, episodes and catch-up (vod.ts), as far as a recording needing their connection goes */
export interface Films {
  watched: (sourceId: string) => Watched | undefined
  /** Ends what `watched` gave, and tells whoever was watching */
  end: (w: Watched, why: string) => void
}

/** A channel being opened, and how many are waiting for it */
/** Something that uses a provider's stream only for as long as nobody else needs it */
interface Yielding {
  using: (sourceId: string) => boolean
  /** Gives up its stream (on this login, if given). Returns whether it had one. */
  giveWay: (sourceId: string, login?: number) => boolean
}

interface Opening { tuner: Promise<Tuner>, asking: number, ctrl: AbortController }

/** A channel left within this long of being tuned was only passed on the way to another (ms) */
const PASSED_MS = 10_000

export class Tuners {
  private byKey = new Map<string, Tuner>()
  private byId = new Map<string, Tuner>()
  private opening = new Map<string, Opening>()
  private slots = new Map<string, Slot>()
  /** Conversions that were let in and whose ffmpeg doesn't run yet: it waits for the channel, and what is in it */
  private starting = new Set<string>()

  constructor (private app: App) {
    // (a server before this one may have been killed, or lost its power)
    this.clearBuffers()
    app.limiter.publicOnly = (id) => app.source(id)?.publicOnly
    app.limiter.reclaim = (sourceId, forRecording, label) =>
      this.reclaim(sourceId, forRecording ? label.replace(/^recording /, '') : undefined)
    app.limiter.busyChannels = (sourceId) => this.all()
      .filter((t) => t.sourceId === sourceId && t.profile === 'original' && !t.closed)
      .map((t) => ({
        channelId: t.channel.id,
        name: t.channel.name,
        viewers: this.watching(t),
        recording: t.recordings.size > 0,
      }))
    app.onSettings((s) => { for (const t of this.byId.values()) t.linger = s.tunerLingerSeconds })
  }

  get (id: string) { return this.byId.get(id) }
  forChannel (channelId: string, profile = 'original') { return this.byKey.get(channelId + '|' + profile) }
  all () { return [...this.byId.values()] }
  /** Another graphics chip was chosen: the channels being converted go over to it without anybody noticing */
  convertAnew () { for (const t of this.byId.values()) t.convertAnew() }

  /** The tuner for a channel, starting one (and taking a provider connection) if needed. */
  open (ch: Channel, profile = 'original', opts: OpenOptions = {}): Promise<Tuner> {
    const key = ch.id + '|' + profile
    const existing = this.byKey.get(key)
    if (existing && !existing.closed) return Promise.resolve(existing)
    let pending = this.opening.get(key)
    if (!pending) {
      const ctrl = new AbortController()
      const made: Opening = { asking: 0, ctrl, tuner: this.create(ch, profile, { ...opts, signal: ctrl.signal }) }
      const done = () => { if (this.opening.get(key) === made) this.opening.delete(key) }
      made.tuner.then(done, done)
      this.opening.set(key, pending = made)
    }
    return this.waitFor(key, pending, opts.signal)
  }

  /** One asker's wait for a channel that is being opened. When the last of them gives up, so does the opening. */
  private waitFor (key: string, opening: Opening, signal?: AbortSignal): Promise<Tuner> {
    opening.asking++
    if (!signal) return opening.tuner
    return new Promise((resolve, reject) => {
      const leave = () => {
        reject(new DOMException('No longer wanted', 'AbortError'))
        if (--opening.asking > 0) return
        // (whoever asks for it from here on starts afresh)
        if (this.opening.get(key) === opening) this.opening.delete(key)
        opening.ctrl.abort()
      }
      if (signal.aborted) { leave(); return }
      signal.addEventListener('abort', leave, { once: true })
      opening.tuner.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave))
    })
  }

  /**
   * A player goes to another channel (`next`), or to something else. One it had only just come to is
   * closed at once, not kept for later: it was passed on the way, and the provider's stream is needed.
   */
  leave (id: string, viewer: string, next?: string) {
    const t = this.byId.get(id)
    if (!t) return
    t.removeViewer(viewer)
    if (t.closed || t.channel.id === next || Date.now() - t.started > PASSED_MS) return
    const root = this.forChannel(t.channel.id) ?? t
    if (this.watching(root) === 0 && this.tree(root).every((d) => d.recordings.size === 0)) this.closeTree(root)
  }

  private async create (ch: Channel, profile: string, opts: OpenOptions): Promise<Tuner> {
    const s = this.app.settings
    // (not to be guessed: whoever knows it can watch, and the lock on the channel was asked for when it was opened)
    const id = 't' + randomBytes(9).toString('base64url')
    const label = `${ch.name}${profile !== 'original' ? ' (' + profile + ')' : ''}`
    let input: Input
    let slot: Slot | null = null
    if (profile !== 'original') {
      const max = s.maxTranscodes
      if (!await this.roomToConvert(id)) {
        throw new HttpError(
          503,
          `The server is already transcoding ${max} stream${max > 1 ? 's' : ''} (the limit in Settings). Watch in original quality, or stop another stream.`
        )
      }
      let parent: Tuner
      try {
        parent = await this.open(ch, 'original', opts)
        if (opts.signal?.aborted) throw new DOMException('No longer wanted', 'AbortError')
      } catch (e) { this.starting.delete(id); throw e }
      input = new DerivedInput(
        parent, profile, () => this.app.settings, label,
        (text) => this.app.log('warn', text), () => this.starting.delete(id)
      )
    } else {
      const src = this.app.source(ch.sourceId)
      const address = liveUrl(ch, src)
      const held = await this.app.limiter.acquire(ch.sourceId, opts.label ?? label, {
        recording: opts.recording,
        kind: 'live',
        timeout: opts.recording ? 30_000 : 6000,
        signal: opts.signal,
      })
      if (opts.signal?.aborted) { held.release(); throw new DOMException('No longer wanted', 'AbortError') }
      slot = held
      // The provider counts each login by itself: the stream is asked for with the login the slot is on
      const url = held.url(address)
      if (src?.publicOnly) await mustBePublic(url).catch((e) => { held.release(); throw e })
      const kind = kindOf(url)
      input = kind === 'ts' ? new HttpTsInput(url, () => {
        // Refused: first close a channel nobody is watching any more on this login, then retry
        if (this.reclaim(ch.sourceId, undefined, held.login, ch)) return -1
        return this.app.limiter.inUse(ch.sourceId, held.login) - 1
      }, (learn) => learn
        ? this.app.limiter.refusedSoonAfterClose(ch.sourceId, held.login)
        : this.app.limiter.recentlyFreed(ch.sourceId, held.login), () =>
        new FfmpegInput(url, s.userAgent, label, true), {
        refused: (status) => { this.app.limiter.channelRefused(ch.sourceId, held.login, status) },
        askIn: (picked) => this.app.limiter.channelAskIn(ch.sourceId, held.login, picked),
        came: () => held.came(),
        free: () => hasRoom(src, held.login),
      }, !!src?.publicOnly) : new FfmpegInput(url, s.userAgent, label)
    }
    const minutes = profile === 'original' ? s.timeshiftMinutes : Math.min(30, s.timeshiftMinutes)
    // Until the tuner is registered below, the connection is ours to give back
    let failedEarly = false
    const release = () => { slot?.release(); slot = null; this.starting.delete(id) }
    const options: TunerOptions = {
      id, channel: ch, sourceId: ch.sourceId, profile, input, label,
      bufferDir: this.app.paths.buffers,
      // Room for the timeshift window at up to ~10 Mbit/s
      bufferBytes: Math.round(minutes * 60 * 1.25 * 1024 * 1024),
      audioFix: s.audioFix,
      describeError: (msg, code) => {
        // (a lower quality only passes on what the channel itself was told)
        if (code !== 'connection_limit' || profile !== 'original') return msg
        // The provider refused one more stream: now we know the account's limit (until it's set on the source)
        const others = Math.max(1, this.app.limiter.inUse(ch.sourceId) - 1)
        this.app.limiter.learn(ch.sourceId, others)
        this.app.log(
          'info',
          `${this.app.source(ch.sourceId)?.name ?? 'provider'} refused another stream (${msg}); treating its limit as ${others} until one is set on the source`
        )
        return this.app.limiter.limitError(ch.sourceId, others).message
      },
      // Someone is waiting for a stream on this source: no keeping it for later, then. (Not while the channel is
      // being recorded: a recording is no viewer, and a lower quality that nobody watched any more closed it.)
      onIdle: (tt) => {
        if (!this.app.limiter.wanted(tt.sourceId) || this.watching(tt) > 0) return
        if (this.tree(tt).every((d) => d.recordings.size === 0)) this.closeTree(tt)
      },
      onClose: (tt) => {
        // An input that fails the moment it starts (ffmpeg missing) closes the tuner inside its constructor
        if (!this.byId.has(tt.id)) {
          failedEarly = true
          release()
          return
        }
        // Players still asking about it are told why it ended (instead of "gone", which makes them reconnect)
        if (tt.error) {
          this.failed.set(tt.id, { error: tt.error, code: tt.errorCode })
          setTimeout(() => this.failed.delete(tt.id), 120_000).unref?.()
        }
        this.byId.delete(tt.id)
        this.starting.delete(tt.id)
        if (this.byKey.get(tt.channel.id + '|' + tt.profile) === tt) this.byKey.delete(tt.channel.id + '|' + tt.profile)
        const sl = this.slots.get(tt.id)
        if (sl) { sl.release(); this.slots.delete(tt.id) }
        this.app.events.send({ type: 'tuners' })
        const s = Math.round((Date.now() - tt.started) / 1000)
        const came = tt.firstDataAt ? `first data after ${((tt.firstDataAt - tt.started) / 1000).toFixed(1)} s` : 'nothing came'
        const again = tt.reconnects ? `, ${tt.reconnects} reconnects` : ''
        this.app.log('info', `tuner closed: ${tt.label} after ${s} s (${came}${again})${tt.error ? ' — ' + tt.error : ''}`)
      },
    }
    let t: Tuner
    try { t = new Tuner(options) } catch (e) { release(); throw e }
    if (failedEarly) throw new HttpError(503, t.error ?? 'The stream could not be started.')
    t.linger = s.tunerLingerSeconds
    if (slot) this.slots.set(id, slot)
    this.byId.set(id, t)
    this.byKey.set(ch.id + '|' + profile, t)
    t.on('status', () => this.app.events.send({ type: 'tuners' }))
    this.app.events.send({ type: 'tuners' })
    this.app.log('info', `tuner opened: ${label} (${input.describe})`)
    return t
  }

  /** Set by the server: movies and catch-up use the provider's connections too */
  films: Films = { watched: () => undefined, end: () => undefined }

  /** Set by the server: programmes being saved from the provider's archive, and films looked into early */
  readonly yielding: Yielding[] = []

  /** Is this source's stream used by something that gives it up as soon as anybody needs it? */
  isSpare (sourceId: string) { return this.yielding.some((y) => y.using(sourceId)) }

  /** Set by the server: ends iPhone (HLS) streams whose player has gone quiet, but not this channel's */
  freeQuiet: (except?: string) => number = () => 0

  /**
   * May one more video be converted? When the limit is reached, what nobody watches any more ends: a quality
   * this player just left (it is kept for a moment, in case somebody comes back), a channel it passed. What a
   * player lets go of at the same time as it asks for something else is given a moment to say so. `forTuner`: a
   * channel's, whose ffmpeg may only start seconds from now. It is counted from this very moment, or whoever asks
   * meanwhile would be let in as well.
   */
  async roomToConvert (forTuner?: string): Promise<boolean> {
    const max = this.app.settings.maxTranscodes
    const full = () => max > 0 && countRunning('transcode') + this.starting.size >= max
    for (let tries = 0; full(); tries++) {
      const unwatched = this.all().find((t) => t.profile !== 'original' && !t.closed && this.isLeft(t))
      if (unwatched) unwatched.close()
      else if (!this.freeQuiet()) {
        if (tries >= 20) return false
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    if (forTuner) this.starting.add(forTuner)
    return true
  }
  /** One that was let in runs by now, or won't: it is counted by its ffmpeg, or not at all */
  conversionBegan (id: string) { this.starting.delete(id) }
  /** Nobody is on this very tuner (others may be on the channel in another quality) */
  private isLeft (t: Tuner) { return t.viewerCount === 0 && t.recordings.size === 0 }

  private onSource (sourceId: string, login?: number) {
    return this.all().filter((t) => t.sourceId === sourceId && t.profile === 'original' && !t.closed &&
      (login === undefined || this.slots.get(t.id)?.login === login))
  }
  /** Channels ended for devices whose leader went elsewhere: their players wait for what it plays next */
  readonly gaveWay = new Set<string>()

  /**
   * A device goes somewhere else, and these keep in step with it (watching together). They are about to follow
   * it there, and until they do, what they have on other channels is the stream it needs: with one stream it
   * could never change channel. Their part in those channels ends now, and a channel nobody else is on closes.
   */
  goAlong (devices: string[], next?: string) {
    for (const t of devices.length ? this.all() : []) {
      if (t.closed || t.channel.id === next) continue
      const theirs = [...t.viewers].filter(([, v]) => !!v.device && devices.includes(v.device))
      if (!theirs.length) continue
      for (const [viewer] of theirs) t.removeViewer(viewer)
      const root = this.forChannel(t.channel.id) ?? t
      if (root.closed || this.watching(root) > 0 || this.tree(root).some((d) => d.recordings.size > 0)) continue
      for (const d of this.tree(root)) {
        this.gaveWay.add(d.id)
        setTimeout(() => this.gaveWay.delete(d.id), 60_000).unref?.()
      }
      this.closeTree(root)
    }
  }

  private isIdle (t: Tuner) { return this.watching(t) === 0 && t.recordings.size === 0 }

  /**
   * How many of a source's streams would be let go of if this device asked for another channel: those of channels
   * that are only kept for a moment, and of the one it is on itself, unless somebody else is on it too.
   * `also`: the devices that keep in step with it, which go where it goes (goAlong).
   */
  letGoFor (sourceId: string, device?: string, also: string[] = []) {
    const its = (d?: string) => !!d && !!device && (d === device || also.includes(d))
    const gone = (t: Tuner) => t.recordings.size === 0
      && [...t.viewers].every(([k, v]) => k.startsWith('derived:') || its(v.device))
    return this.onSource(sourceId).filter((t) => this.tree(t).every(gone)).length
  }

  /** The tuner a recording would take the connection of: one that is only being watched */
  private onlyWatched (sourceId: string) { return this.onSource(sourceId).find((t) => t.recordings.size === 0) }

  private viewersOf (t: Tuner): string[] {
    return [
      ...new Set(this.tree(t).flatMap((d) => [...d.viewers.values()].map((v) => v.userId)).filter(Boolean) as string[]),
    ]
  }

  /** What would have to stop for this channel to be recorded now. Undefined: nothing, or nothing that can. */
  inTheWay (ch: Channel): Watched | undefined {
    const open = this.forChannel(ch.id)
    const { limiter } = this.app
    const limit = limiter.limitFor(ch.sourceId)
    if ((open && !open.closed) || !limit || limiter.inUse(ch.sourceId) < limit) return undefined
    if (this.onSource(ch.sourceId).some((t) => this.isIdle(t)) || this.isSpare(ch.sourceId)) return undefined
    const t = this.onlyWatched(ch.sourceId)
    if (t) {
      return {
        kind: 'live',
        title: t.channel.name,
        channelId: t.channel.id,
        users: this.viewersOf(t),
        sourceId: ch.sourceId,
      }
    }
    return this.films.watched(ch.sourceId)
  }

  /** Stops what is in the way of a recording, whatever the settings say (someone was asked, and agreed) */
  makeWay (ch: Channel, title: string) {
    if (this.inTheWay(ch)) this.takeOver(ch.sourceId, title)
  }

  /** Ends one thing that is only being watched, for a recording. The people watching are told why. */
  private takeOver (sourceId: string, title: string): boolean {
    // (a kids profile isn't told the name: it may be one for adults)
    const why = (users: string[]) =>
      `Your provider's stream was needed to record ${users.some((u) => this.app.auth.user(u)?.kids) ? 'a programme' : title}.`
    const t = this.onlyWatched(sourceId)
    if (t) {
      this.stoppedBy.set(t.id, 'A recording')
      setTimeout(() => this.stoppedBy.delete(t.id), 10 * 60_000).unref?.()
      for (const u of this.viewersOf(t)) {
        this.app.events.send(
          { type: 'stopped', kind: 'live', tunerId: t.id, channelId: t.channel.id, by: 'A recording', why: why([u]) },
          u
        )
      }
      this.closeTree(t)
      return true
    }
    const film = this.films.watched(sourceId)
    if (film) this.films.end(film, why(film.users))
    return !!film
  }

  /**
   * The provider is at its connection limit: close a tuner nobody is using, or stop something that
   * gives way to anything, or else — for a recording
   * (`recording` is its name), when allowed — end something people are only watching. `asking`: the channel the
   * provider refuses, which must not be what is closed for it.
   */
  private reclaim (sourceId: string, recording?: string, login?: number, asking?: Channel): boolean {
    const before = this.app.limiter.inUse(sourceId, login)
    this.freeQuiet(asking?.id)
    if (this.app.limiter.inUse(sourceId, login) < before) return true
    const idle = this.onSource(sourceId, login).find((t) => this.isIdle(t) && t.channel.id !== asking?.id)
    if (idle) { this.closeTree(idle); return true }
    if (this.yielding.some((y) => y.giveWay(sourceId, login))) return true
    if (recording && this.app.settings.recordingsPreempt) return this.takeOver(sourceId, recording)
    return false
  }

  /** A channel's tuner and the transcodes made from it */
  private tree (t: Tuner) { return this.all().filter((d) => d.channel.id === t.channel.id && !d.closed) }

  /** People on a channel in any quality (someone watching only a transcode is still watching it) */
  private watching (t: Tuner) { return this.tree(t).reduce((n, d) => n + d.viewerCount, 0) }

  private closeTree (t: Tuner) {
    for (const d of this.tree(t)) if (d !== t) d.close()
    t.close()
  }

  /** Tuners that ended with an error in the last two minutes */
  readonly failed = new Map<string, { error: string, code?: string }>()
  /** Tuners an admin stopped recently, and by whom (their players are told rather than reconnecting) */
  readonly stoppedBy = new Map<string, string>()

  /** Admin stop: everyone watching is told (and their players don't reconnect) */
  stop (id: string, by = 'An admin') {
    const t = this.byId.get(id)
    if (!t) return
    const users = new Set([...t.viewers.values()].map((v) => v.userId).filter(Boolean) as string[])
    for (const d of this.all()) {
      if (d.channel.id === t.channel.id) for (const v of d.viewers.values()) if (v.userId) users.add(v.userId)
    }
    this.stoppedBy.set(t.id, by)
    setTimeout(() => this.stoppedBy.delete(t.id), 10 * 60_000).unref?.()
    for (const u of users) {
      this.app.blockFor(u, t.channel.id)
      this.app.events.send({ type: 'stopped', kind: 'live', tunerId: t.id, channelId: t.channel.id, by }, u)
    }
    this.closeTree(t)
  }

  info (): TunerInfo[] {
    return this.all().map((t) => ({
      id: t.id,
      channelId: t.channel.id,
      channelName: t.channel.name,
      sourceId: t.sourceId,
      profile: t.profile,
      viewers: t.viewerCount,
      recordings: t.recordings.size,
      started: t.started,
      bytes: t.total,
      bitrate: Math.round(t.bitrate),
      status: t.status,
      error: t.error,
      audio: t.mediaSummary().audioCodec,
      video: t.mediaSummary().videoCodec,
      transcoding: t.profile !== 'original' || t.audioFixed,
      bufferSeconds: t.lastDataAt ? Math.round((t.lastDataAt - t.startTime) / 1000) : 0,
      viewerNames: [...new Set([...t.viewers.values()].map((v) => v.userName).filter(Boolean))],
      input: t.inputDescription,
    } as TunerInfo))
  }

  /** What each device is watching live */
  onDevices () {
    return this.all().flatMap((t) =>
      [...t.viewers.values()].filter((v) => v.device).map((v) => ({
        device: v.device,
        title: t.channel.name,
        how: t.profile === 'original' ? t.audioFixed ? 'remux' : 'direct' : 'transcode',
      })))
  }

  /** The server is stopping */
  closeAll () {
    for (const t of this.all()) t.close()
    this.clearBuffers()
  }

  /**
   * Removes what channels kept on the disk. A channel does that itself a moment after it closes, for the sake of
   * whoever still reads; a server that stops is gone before that moment, and each file is as large as the
   * television it held.
   */
  private clearBuffers () {
    const { buffers } = this.app.paths
    try {
      for (const left of readdirSync(buffers)) {
        if (left.endsWith('.ts')) try { rmSync(join(buffers, left), { force: true }) } catch { /* the next start */ }
      }
    } catch { /* (it starts, and stops, all the same) */ }
  }
}

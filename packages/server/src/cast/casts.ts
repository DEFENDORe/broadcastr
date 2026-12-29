// Chromecasts, and TVs with Google Cast in them, as devices that can be driven (data/remotes.ts): which there are, what
// each plays, and doing with it what a remote asks. What is sent to them is made ready in api/routes/cast.ts.
//
// The server talks to them, not the browser: so it works from any phone or TV, and goes on when that one is closed.

import { randomBytes } from 'node:crypto'
import {
  readState, type RemoteCommand, type RemoteDevice, type RemoteItem, type RemoteState,
} from '@broadcastr/core/remote'
import type { Play } from '@broadcastr/core/types'
import type { App } from '../app'
import { HttpError, type Ctx } from '../http/router'
import { passed } from '../net/passed'
import { CastLink, type MediaStatus, type Volume } from './link'
import { findCasts, type FoundCast } from './mdns'

/** Looked for this often (ms) while somebody has the app open, and forgotten when not heard of for so long */
const LOOK = 60_000
const FORGET = 10 * 60_000
/** Several presses close together are one: of a skip, or of channel up (ms) */
const SETTLE = 500
const STEP = 0.05
/** How far somebody has got is kept this often (ms) */
const KEEP = 10_000
/** What breaks off is begun again so often within a minute, and then no more */
const TRIES = 3
/** Ended this long (s) before its end, a film was cut short */
const SHORT = 90

/** Something that is to be played, as far as is known before anything is asked of anybody */
export interface CastTitle {
  title: string
  sub: string
  live: boolean
  duration: number
  /** For the history */
  play: Pick<Play, 'kind' | 'itemId' | 'groupId' | 'title' | 'sub' | 'image'>
}

/** …and ready to be fetched */
export interface CastMedia {
  /** What the device asks for first, and its type */
  file: string
  type: string
  /** It can go to any place in it by itself (a plain file). Anything else is asked for anew from there. */
  whole: boolean
  /** Where in the title its clock begins (s), and where on that clock to start */
  offset: number
  start: number
  /** Subtitles are at subs.vtt */
  subs?: { lang?: string, label: string }
  /** Its picture is converted already: nothing else is left to try */
  converted: boolean
  serve: (ctx: Ctx, file: string, part?: string) => unknown
}

/** What this needs to know of playing (api/routes/cast.ts) */
export interface CastHow {
  /** Is it there, and may whoever asks play it? Throws if not. */
  title: (ctx: Ctx, item: RemoteItem) => CastTitle
  ready: (ctx: Ctx, item: RemoteItem, on: CastFor) => Promise<CastMedia>
  /** Lets go of what was made ready */
  end: (userId: string, device: string) => void
  /** The channel or episode after this one, or before it */
  step: (ctx: Ctx, item: RemoteItem, by: 1 | -1) => Promise<RemoteItem | undefined>
  /** What comes by itself when it is over */
  after: (ctx: Ctx, item: RemoteItem) => Promise<RemoteItem | undefined>
  picture: (ctx: Ctx, image: string) => unknown
  progress: (userId: string, item: RemoteItem, title: string, position: number, duration: number) => void
}

export interface CastFor { device: string, name: string, model: string, at?: number, convert: boolean }

interface Known extends FoundCast { seen: number }

/** What plays on one of them, and for whom */
interface Session {
  /** In the address of what it plays: whoever has it may fetch that, and nothing else */
  key: string
  device: string
  userId: string
  /** Of whoever started it: what comes next by itself is asked for in their name */
  ctx: Ctx
  item: RemoteItem
  about: CastTitle
  media?: CastMedia
  link?: CastLink
  /** The TV has taken it: what it says is about this, and no longer about what was there before */
  loaded?: boolean
  status: RemoteState['status']
  error?: string
  /** Where in it (s), and when that was so */
  position: number
  at: number
  duration: number
  /** A start that has been overtaken by another notices by this */
  turn: number
  timer?: NodeJS.Timeout
  broke: number[]
  began: number
  seconds: number
  counted: number
}

const castId = (id: string) => 'cast:' + id
export const isCast = (id: string) => id.startsWith('cast:')
const words = (e: unknown) => (e instanceof HttpError ? e.message : undefined)

export class Casts {
  how!: CastHow
  /** Somebody has watched something there (for the history) */
  watched: (userId: string, play: Omit<Play, 'id' | 'updated' | 'seconds'>, seconds: number) => void = () => undefined
  /** Something changed: whoever has the app open is told (data/remotes.ts) */
  changed: () => void = () => undefined
  /** Where the server listens; none while only this computer may connect, and then there is nothing to cast to */
  private at?: { host: string, port: number }
  private known = new Map<string, Known>()
  private sessions = new Map<string, Session>()
  private links = new Map<string, Promise<CastLink>>()
  private volumes = new Map<string, Volume>()
  private looking = setInterval(() => this.look(), LOOK)
  private counting = setInterval(() => this.count(), 1000)
  private keeping = setInterval(() => { for (const s of this.sessions.values()) this.keep(s) }, KEEP)

  constructor (private app: App) {
    for (const t of [this.looking, this.counting, this.keeping]) t.unref()
    app.onSettings((s, before) => { if (s.cast !== before.cast) this.begin(this.at) })
  }

  /** `at`: where devices on the network can fetch from. Undefined: they can't, so there are none. */
  begin (at: { host: string, port: number } | undefined) {
    this.at = at
    if (at && this.app.settings.cast) { this.look(true); return }
    for (const s of [...this.sessions.values()]) this.end(s)
    for (const l of this.links.values()) void l.then((x) => x.close(), () => undefined)
    this.known.clear()
    this.changed()
  }

  private get on () { return !!this.at && this.app.settings.cast }

  private look (now = false) {
    if (!this.on) return
    // (a pretend one, on this computer, in place of the network's: the tests)
    const pretend = process.env.BROADCASTR_PRETEND_CAST
    if (pretend) {
      const [host, port, model = 'Chromecast'] = pretend.split(':')
      this.found({ id: 'pretend', name: 'Pretend TV', model, host, port: Number(port) })
      return
    }
    // (opened for the volume, with nothing playing)
    for (const [id, l] of this.links) {
      if (this.sessions.has(id)) continue
      this.links.delete(id)
      void l.then((x) => x.close(), () => undefined)
    }
    if (!now && !this.app.events.count) return
    findCasts((d) => this.found(d))
    let gone = false
    for (const [id, k] of this.known) {
      if (passed() - k.seen < FORGET || this.sessions.has(id)) continue
      gone = this.known.delete(id) || gone
    }
    if (gone) this.changed()
  }

  private found (d: FoundCast) {
    if (!this.on) return
    const id = castId(d.id)
    const had = this.known.get(id)
    this.known.set(id, { ...d, seen: passed() })
    if (had?.name === d.name) return
    if (!had) this.app.log('info', `found ${d.name} on the network (Google Cast)`)
    this.changed()
  }

  /** For somebody at home. What another profile plays there is theirs: only that it is in use is said. */
  list (userId: string): RemoteDevice[] {
    if (!this.on) return []
    return [...this.known].map(([id, k]): RemoteDevice => {
      const s = this.sessions.get(id)
      const base = { id, name: k.name, kind: 'tv' as const, cast: true as const }
      if (s && s.userId !== userId) return { ...base, state: null, age: 0, busy: true }
      return { ...base, state: this.state(id, s), age: 0 }
    }).sort((a, b) => a.name.localeCompare(b.name))
  }

  name (id: string) { return this.known.get(id)?.name }

  private state (id: string, s?: Session): RemoteState {
    const v = this.volumes.get(id)
    const sound = { volume: v?.level ?? 1, muted: !!v?.muted, full: true, atLive: true }
    if (!s) return readState({ status: 'idle', ...sound })
    return readState({
      item: s.item,
      title: s.about.title,
      sub: s.error ?? s.about.sub,
      status: s.status,
      live: s.about.live,
      position: this.place(s),
      to: s.about.live ? 0 : s.duration,
      ...sound,
    })
  }

  private place (s: Session) {
    const on = s.status === 'playing' ? (passed() - s.at) / 1000 : 0
    return Math.min(s.position + on, s.duration || Infinity)
  }

  private now (s: Session, status: Session['status'], position = this.place(s)) {
    s.position = Math.max(0, position)
    s.at = passed()
    s.status = status
    this.changed()
  }

  // ---------------------------------------------------------------- Doing what is asked

  async send (ctx: Ctx, id: string, c: RemoteCommand) {
    const user = ctx.user!
    if (ctx.outside) throw new HttpError(403, 'Casting to a TV at home only works from your home network.', 'home_only')
    const known = this.on ? this.known.get(id) : undefined
    if (!known) throw new HttpError(404, "That TV isn't on the network any more.", 'device_gone')
    if (c.do === 'play') return this.play(ctx, id, c.item, c.at)
    const s = this.sessions.get(id)
    if (s && s.userId !== user.id) {
      throw new HttpError(409, `Somebody else is watching on ${known.name}. Pick something to play there instead.`)
    }
    if (c.do !== 'player') return
    if (c.what === 'volume' || c.what === 'mute') return this.sound(id, c.what, c.by ?? 0, c.to ?? 0)
    if (!s) return
    const playing = s.status !== 'paused' && s.status !== 'error'
    switch (c.what) {
      case 'stop': this.end(s); break
      case 'play': if (!playing) this.go(s); break
      case 'pause': if (playing) this.pause(s); break
      case 'toggle': if (playing) this.pause(s); else this.go(s); break
      case 'seek': this.seek(s, c.to ?? 0); break
      case 'skip': this.seek(s, this.place(s) + (c.by ?? 0)); break
      case 'channel': {
        const next = await this.how.step(ctx, s.item, (c.by ?? 1) > 0 ? 1 : -1)
        if (next) this.play(ctx, id, next, undefined, SETTLE)
        break
      }
    }
  }

  private play (ctx: Ctx, id: string, item: RemoteItem, at?: number, wait = 0) {
    // (said at once: that it is locked, or gone)
    const about = this.how.title(ctx, item)
    const had = this.sessions.get(id)
    if (had) this.leave(had)
    const s: Session = {
      key: randomBytes(24).toString('base64url'),
      device: id,
      userId: ctx.user!.id,
      ctx,
      item,
      about,
      link: had?.link,
      status: 'loading',
      position: at ?? 0,
      at: passed(),
      duration: about.duration,
      turn: 0,
      broke: [],
      began: Date.now(),
      seconds: 0,
      counted: passed(),
    }
    this.sessions.set(id, s)
    this.changed()
    this.soon(s, wait, () => void this.start(s, at))
  }

  private soon (s: Session, wait: number, run: () => void) {
    clearTimeout(s.timer)
    s.timer = undefined
    if (!wait) { run(); return }
    s.timer = setTimeout(() => { s.timer = undefined; run() }, wait)
  }

  private here (s: Session) { return this.sessions.get(s.device) === s }

  /** Plays it from `at`. `convert`: it couldn't be shown as it is */
  private async start (s: Session, at?: number, convert = false): Promise<void> {
    const turn = ++s.turn
    const mine = () => turn === s.turn && this.here(s)
    const k = this.known.get(s.device)
    if (!k || !this.at) return
    s.error = undefined
    s.loaded = false
    this.now(s, 'loading', at ?? s.position)
    let media: CastMedia | undefined
    try {
      // (what it had goes first: there may be only the one stream)
      this.how.end(s.userId, s.device)
      s.media = undefined
      const link = await this.link(s.device, k)
      if (!mine()) return
      this.listen(s, link)
      const [made] = await Promise.all([
        this.how.ready(s.ctx, s.item, { device: s.device, name: k.name, model: k.model, at, convert }),
        link.launch(),
      ])
      if (!mine()) return
      media = s.media = made
      this.now(s, 'loading', made.offset + made.start)
      if (!made.whole) await this.warm(s.key, made.file)
      if (!mine()) return
      const status = await link.load(this.loading(s, made, link.here))
      if (!mine()) return
      s.loaded = true
      if (status) this.heard(s, status)
    } catch (e) {
      if (!mine()) return
      const said = words(e)
      const refused = /^(LOAD_FAILED|INVALID|ERROR)/.test((e as Error).message)
      if (refused && media && !media.converted) {
        this.app.log('info', `${k.name} can't show ${s.about.title} as it is: it is converted`)
        return this.start(s, at, true)
      }
      this.app.log('warn', `casting ${s.about.title} to ${k.name}: ${(e as Error).message}`)
      this.how.end(s.userId, s.device)
      s.error = said ?? (refused ? "This TV can't play it." : `${k.name} isn't answering.`)
      this.now(s, 'error')
    }
  }

  /** Asks for it once ourselves, as the TV will: it doesn't wait for a stream to begin, and can't say what is wrong */
  private async warm (key: string, file: string) {
    const { host, port } = this.at!
    const r = await fetch(`http://${host}:${port}/api/cast/${key}/${file}`, { signal: AbortSignal.timeout(90_000) })
    const text = await r.text()
    if (r.ok) return
    let said: string | undefined
    try { said = JSON.parse(text).error } catch { /* not ours */ }
    throw new HttpError(r.status, said || "The stream didn't start.")
  }

  /** (with a number: from another place in it, it is another address) */
  private asked (s: Session, m: CastMedia) { return `${m.file}?n=${s.turn}` }

  private address (s: Session, link: string) { return `http://${link}:${this.at!.port}/api/cast/${s.key}/` }

  private loading (s: Session, m: CastMedia, here: string) {
    const base = this.address(s, here)
    const hls = !m.whole
    return {
      currentTime: s.about.live ? undefined : m.start,
      activeTrackIds: m.subs ? [1] : undefined,
      media: {
        contentId: base + this.asked(s, m),
        contentUrl: base + this.asked(s, m),
        contentType: m.type,
        streamType: s.about.live ? 'LIVE' : 'BUFFERED',
        ...(hls && m.type.includes('mpegurl') ? this.segments(m) : {}),
        duration: !s.about.live && m.whole && s.duration ? s.duration : undefined,
        metadata: {
          metadataType: 0,
          title: s.about.title,
          subtitle: s.about.sub,
          images: s.about.play.image ? [{ url: base + 'picture' }] : [],
        },
        tracks: m.subs
          ? [{
            trackId: 1, type: 'TEXT', subtype: 'SUBTITLES', trackContentId: base + 'subs.vtt',
            trackContentType: 'text/vtt', name: m.subs.label, language: m.subs.lang || 'en',
          }]
          : undefined,
      },
    }
  }

  private segments (m: CastMedia) {
    return m.type.endsWith('#fmp4') ? {
      contentType: 'application/vnd.apple.mpegurl', hlsSegmentFormat: 'fmp4', hlsVideoSegmentFormat: 'fmp4',
    } : { hlsSegmentFormat: 'ts_aac', hlsVideoSegmentFormat: 'mpeg2_ts' }
  }

  private async link (id: string, k: Known): Promise<CastLink> {
    const had = await this.links.get(id)?.catch(() => undefined)
    if (had && !had.closed) return had
    const link = new CastLink(k.host, k.port)
    link.onVolume = (v) => { this.volumes.set(id, v); this.changed() }
    const made = link.open().then(() => link)
    this.links.set(id, made)
    try { return await made } catch (e) { link.close(); throw e }
  }

  /** What the TV says of its player is about this from now on */
  private listen (s: Session, link: CastLink) {
    s.link = link
    link.onMedia = (m) => { if (this.here(s)) this.heard(s, m) }
    link.onTaken = () => { if (this.here(s)) this.end(s, false) }
    link.onClose = () => { if (this.here(s)) this.end(s, false) }
  }

  private heard (s: Session, m: MediaStatus) {
    const { media } = s
    // (still what was there before)
    if (!media || !s.loaded) return
    const plays = m.media?.contentId
    if (plays && !plays.endsWith(`/${s.key}/${this.asked(s, media)}`)) {
      if (!plays.includes('/api/cast/')) this.end(s, false)
      return
    }
    if (media.whole && m.media?.duration && m.media.duration > 0) s.duration = m.media.duration
    const at = m.currentTime === undefined || s.about.live ? undefined : media.offset + m.currentTime
    if (m.playerState === 'IDLE') {
      if (m.idleReason === 'FINISHED') this.over(s)
      else if (m.idleReason === 'ERROR') this.broken(s)
      // (closed with the TV's own remote)
      else if (m.idleReason === 'CANCELLED') this.end(s)
      return
    }
    const status = m.playerState === 'PLAYING' ? 'playing' : m.playerState === 'PAUSED' ? 'paused' : 'buffering'
    // (a place that somebody has just picked, and that is on its way, is not put back)
    if (s.timer && s.status === 'loading') return
    this.now(s, status, at)
  }

  private over (s: Session) {
    const { duration } = s
    if (s.about.live || (duration && this.place(s) < duration - SHORT)) return this.broken(s)
    if (duration) s.position = duration
    this.keep(s)
    const { ctx, item, device } = s
    void this.how.after(ctx, item).catch(() => undefined).then((next) => {
      if (!this.here(s)) return
      try {
        if (next) return this.play(ctx, device, next, 0)
      } catch { /* locked, or gone: that was all */ }
      this.end(s)
    })
  }

  /** It stopped by itself: begun again from there, unless that keeps happening */
  private broken (s: Session) {
    const now = passed()
    s.broke = [...s.broke.filter((t) => now - t < 60_000), now]
    if (s.broke.length > TRIES) {
      this.how.end(s.userId, s.device)
      s.error = 'It stopped, and playing it again did not help.'
      this.now(s, 'error')
      return
    }
    // (stopped before anything was seen of it: as it is, it is no good)
    const seen = s.seconds > 5
    void this.start(s, s.about.live ? undefined : this.place(s), !seen || s.media?.converted)
  }

  private pause (s: Session) {
    this.now(s, 'paused')
    this.keep(s)
    s.link?.control('PAUSE').catch(() => undefined)
  }

  private go (s: Session) {
    const at = s.about.live ? undefined : this.place(s)
    if (s.status === 'error') { s.broke = []; void this.start(s, at); return }
    const { media, link } = s
    // (a channel that stood still is behind, or its stream has ended meanwhile: it is asked for anew. A film goes on,
    // or, if it was paused for so long that nothing is kept of it any more, says that it can't)
    if (!media || !link || s.about.live) { void this.start(s, at); return }
    this.now(s, 'buffering')
    link.control('PLAY').catch(() => { if (this.here(s)) void this.start(s, at) })
  }

  private seek (s: Session, to: number) {
    if (s.about.live) return
    const at = Math.max(0, Math.min(to, s.duration ? s.duration - 5 : to))
    this.now(s, 'loading', at)
    this.soon(s, SETTLE, () => {
      const { media, link } = s
      if (media?.whole && link) {
        link.control('SEEK', { currentTime: at, resumeState: 'PLAYBACK_START' })
          .catch(() => { if (this.here(s)) void this.start(s, at) })
      } else void this.start(s, at, media?.converted)
    })
  }

  private async sound (id: string, what: 'volume' | 'mute', by: number, to: number) {
    const k = this.known.get(id)!
    const link = await this.link(id, k).catch(() => {
      throw new HttpError(504, `${k.name} isn't answering. Is it on?`)
    })
    const had = this.volumes.get(id) ?? {}
    const v = what === 'mute' ? { muted: to > 0 }
      : { level: Math.min(1, Math.max(0, (had.level ?? 0.5) + (by > 0 ? STEP : -STEP))) }
    this.volumes.set(id, { ...had, ...v })
    this.changed()
    await link.volume(v).catch(() => undefined)
  }

  // ---------------------------------------------------------------- What is kept of it

  private count () {
    for (const s of this.sessions.values()) {
      if (s.status === 'playing') s.seconds += (passed() - s.counted) / 1000
      s.counted = passed()
    }
  }

  private keep (s: Session) {
    if (s.about.live || s.item.kind === 'catchup' || !s.duration || s.status === 'loading' || s.seconds < 5) return
    this.how.progress(s.userId, s.item, s.about.title, this.place(s), s.duration)
  }

  /** Nothing more of this one: what it had is let go of, and it goes into the history */
  private leave (s: Session) {
    clearTimeout(s.timer)
    s.turn++
    this.keep(s)
    this.how.end(s.userId, s.device)
    this.sessions.delete(s.device)
    const client = this.known.get(s.device)?.name ?? 'Chromecast'
    this.watched(s.userId, { ...s.about.play, started: s.began, client }, s.seconds)
  }

  /** `close`: its player there is closed too */
  private end (s: Session, close = true) {
    if (!this.here(s)) return
    this.leave(s)
    if (close) s.link?.stop()
    s.link?.close()
    this.changed()
  }

  /** What a TV asks for, by the address it was given */
  serve (ctx: Ctx, key: string, file: string, part?: string) {
    const s = [...this.sessions.values()].find((x) => x.key === key)
    if (!s || ctx.outside || !this.app.auth.user(s.userId)) throw new HttpError(404, 'This stream has ended.')
    // (its player is a page of Google's, which may read an answer only if that says so. The address is the secret)
    ctx.res.setHeader('access-control-allow-origin', '*')
    if (file === 'picture') return this.how.picture(ctx, s.about.play.image ?? '')
    if (!s.media) throw new HttpError(404, 'This stream has ended.')
    return s.media.serve(ctx, file, part)
  }

  close () {
    clearInterval(this.looking)
    clearInterval(this.counting)
    clearInterval(this.keeping)
    this.changed = () => undefined
    for (const s of [...this.sessions.values()]) this.end(s)
    for (const l of this.links.values()) void l.then((x) => x.close(), () => undefined)
  }
}

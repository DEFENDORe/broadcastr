// The player. One <video> element for the whole app; views just tell the controller what to
// play and where to show it.
//
// What it is doing is in state.ts, which everything that shows it reads. Top to bottom: asking the server for
// something to play, playing the answer (MPEG-TS, HLS or a plain file), the controls, letting go of what played,
// errors, and the end. Its parts are in files of their own: how it helps itself when a picture stands still or a file
// won't play (recovery.ts), subtitles (subtitleTracks.ts), skipping, easing, pictureCheck and recordingNow.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { isCouch } from '../input/couch'
import { withUnlock } from '../ui/PinPrompt'
import { WatchTracker, targetOf } from '../data/stats'
import type Hls from 'hls.js'
import type mpegts from 'mpegts.js'
import { loadHls, loadMpegts } from './libs'
import type { Channel, Recording } from '@broadcastr/core/types'
import { appStore, toast, bump } from '../app/state'
import { backend } from '../backend'
import { api } from '../backend/http'
import type { PlayPlan, TunerStatus, AudioTrackInfo, SubtitleInfo } from '@broadcastr/core/play'
import { RemoteTunerSource, RemoteFileSource } from './remoteSources'
import { fromMpegts, type MediaDetails, type AudioFixInfo } from './mediaInfo'
import { keyframeBefore, type ByteSource } from './source'
import { SLOWER, mayBegin, stillFilling } from './cushion'
import { NOT_SUPPORTED, timestampBaseOf, TsPlayback } from './TsPlayback'
import type { TsEngine, TsPlaybackEvents } from './tsEngine'
import { OwnTs } from './ownTs'
import { byOwnPlayer, filmByOwnPlayer, held, ownCaps, ownFailed, ownShows } from './ownPlayer'
import { OwnVideo } from './ownVideo'
import { tooMuch } from './keepsUp'
import { isLight } from '../lib/light'
import { BehindLive } from './behindLive'
import { canAirplay, hasMse, nativeHlsOnly } from './engines'
import { convertFirst, rememberConvertFirst } from './convertFirst'
import { archiveJump, NEARLY_NOW } from './reach'
import { programmeFrom } from './carryOn'
import { archiveLoader } from './archiveLoader'
import { refusedInWords } from './refused'
import { keepPicture, forgetPicture } from './lastPicture'
import { canResume, nextRecording } from '@broadcastr/core/lib/recordings'
import { laterStart } from '@broadcastr/core/lib/catchup'
import { STREAM_EPOCH, worthAsking } from '@broadcastr/core/together'
import { errMsg, fmtDuration } from '@broadcastr/core/lib/util'
import { leaveScreen } from './pictureScreen'
import {
  playerStore, itemId, isTv, sameThing, watching, itemTitle, type PlayItem, type PlayerMode, type PlayerState,
} from './state'
import { clientCaps } from './caps'
import { whenNoPicture } from './noPicture'
import { osd } from './note'
import { streamsOf } from './streams'
import { sameChannel } from './trail'
import { SubtitleTracks } from './subtitleTracks'
import { Skipping } from './skipping'
import { EASED, Easing } from './easing'
import { PictureCheck } from './pictureCheck'
import { RecordingNow } from './recordingNow'
import { FULL_WAITS, Recovery } from './recovery'

/** A live channel's captions, as the player's list of subtitles has them, and where the choice is kept */
const CAPTIONS: SubtitleInfo = { index: 0, label: 'Closed captions', url: '', live: true }
const CAPTIONS_KEY = 'broadcastr.captions'
const captionsOn = () => { try { return localStorage.getItem(CAPTIONS_KEY) === '1' } catch { return false } }
/** Channel steps closer together than this are one run (ms) */
const STEP_RUN = 1200
/** …and this long after the last of them it is the one that is meant */
const STEP_SETTLE = 400
/** Holding the button goes on by one this often: slow enough to read the names */
const STEP_HELD = 300

export interface PlayOptions {
  /** Wait this long (ms) before asking the server, in case something else is picked meanwhile */
  settle?: number
  lineup?: Channel[]
  mode?: PlayerMode
  /** Server: picture quality ('' = the profile's setting, 'original', '1080p', '720p', '480p') */
  quality?: string
  /** Server: audio track index */
  audio?: number
  /** Server: force how a file is played */
  force?: 'direct' | 'remux' | 'transcode'
  /** Start here (seconds) instead of the saved position */
  at?: number
  /** On this device, whatever else is being driven from it (app/remotes.ts) */
  here?: boolean
  /** Started by the player itself (fallback/recovery), not the user: refused if an admin stopped it */
  auto?: boolean
}

/** How long a repackaged film may show no picture once its details have come (ms) */
const PICTURE_WAIT = 10_000

/** The server may need this long (ms) to say how something is played: a provider's film is looked into first */
const ANSWER_WAIT = 75_000
/** …and once it has, this long (ms) to show something */
const START_WAIT = 30_000

/** Live TV plays this far behind the newest the server has (ms), and a skip goes no nearer */
const LIVE_BACK = 5000

const absolute = (u: string) => new URL(u, location.href).href
const withToken = (u: string) => {
  const a = new URL(u, location.href)
  if (!a.searchParams.has('st')) a.searchParams.set('st', appStore.get().streamToken)
  return a.href
}
/** The video's own address. Sent to a TV with AirPlay, the TV fetches it, and it isn't signed in: that is in it. */
/** What plays, for whoever asks how: the Android TV app's own player */
const OWN = "the app's own player"
const fetchable = (u: string) => (canAirplay() ? withToken(u) : u)

const set = playerStore.set
const get = playerStore.get

/** Three segments of an iPhone's channel, which is where its player begins by itself */
export const SPARE = 6

/** What somebody did to what plays: pause or play, a skip (seconds), a place on the bar (as it counts), live */
export type PersonDid =
  | { what: 'play' | 'pause' | 'live' }
  | { what: 'skip', by: number }
  | { what: 'seek', to: number }
  | { what: 'episode' | 'channel', by: 1 | -1 }

export class PlayerController {
  /** The subtitles' lines, and when they are due */
  readonly subs = new SubtitleTracks(this)
  /** Back and forward by some seconds */
  readonly skipping = new Skipping(this)
  /** A smaller picture, for a device that is too slow for this one */
  readonly easing = new Easing(this)
  /** Whether a file that plays has a picture and sound here */
  readonly check = new PictureCheck(this)
  /** Recording the channel that is on */
  readonly recorder = new RecordingNow(this)
  /** What is done when the picture stops or never comes */
  readonly recovery = new Recovery(this)
  readonly video: HTMLVideoElement
  source: ByteSource | null = null
  ts: TsEngine | null = null
  private hls: Hls | null = null
  private mp: mpegts.Player | null = null
  token = 0
  private lastSave = 0
  private tsSeq = 0
  private recoveries: number[] = []
  private mpegtsLib: typeof mpegts | null = null

  constructor () {
    const v = this.video = document.createElement('video')
    v.playsInline = true
    v.preload = 'auto'
    v.muted = get().muted
    v.volume = Math.min(1, Math.max(0, get().volume))
    v.className = 'player-video'
    v.addEventListener('playing', () => {
      clearTimeout(this.loadTimer)
      this.held = this.ours = false
      this.recovery.wentOn()
      set({ status: 'playing', error: null, waiting: false })
    })
    v.addEventListener('pause', () => {
      // (holding still to fill up is our own doing, not a pause)
      if (this.recovery.filling) return
      // (played again since: this comes a moment late)
      if (!v.paused) return
      // (a video that has run to its end pauses too)
      if (!v.ended && !this.ours) { this.held = true; this.recovery.pausedAt = Date.now() }
      this.ours = false
      if (get().status !== 'error' && get().item) set({ status: 'paused' })
      this.saveProgress(true)
    })
    v.addEventListener('waiting', () => {
      this.recovery.saidWaiting = Date.now()
      // (also when play was pressed and nothing is in hand, as after a long pause: "paused" would look like it did
      // nothing, until the picture moves)
      if (get().status === 'playing' || (get().status === 'paused' && !v.paused)) set({ status: 'buffering' })
      this.recovery.ranDry()
    })
    v.addEventListener('seeked', () => this.recovery.landed())
    v.addEventListener('seeked', () => void this.subs.feedSubs())
    v.addEventListener('loadedmetadata', () =>
      set({
        width: v.videoWidth,
        height: v.videoHeight,
        // (a film being converted is only as long yet as what has arrived of it: the plan knows better)
        duration: this.ts || get().live || this.plan?.type === 'stream' ? get().duration : v.duration,
      }))
    v.addEventListener('loadeddata', () => set({ pictured: true }))
    v.addEventListener('resize', () => set({ width: v.videoWidth, height: v.videoHeight }))
    // (before anything the press is for: a mute button pressed then sees that there is sound)
    const touched = (e: Event) => this.soundAllowed(e)
    window.addEventListener('click', touched, true)
    window.addEventListener('keydown', touched, true)
    v.addEventListener('volumechange', () => {
      if (!v.muted) this.refusedSound = false
      // (the sleep timer turning it down isn't a setting to remember)
      if (this.fullVolume !== null) return
      set({ muted: v.muted, volume: v.volume })
      // (nor is the browser wanting it without sound)
      if (this.hushed && v.muted) return
      this.hushed = false
      localStorage.setItem('broadcastr.muted', v.muted ? '1' : '0')
      localStorage.setItem('broadcastr.volume', String(v.volume))
    })
    v.addEventListener('ended', () => {
      this.held = false
      this.saveProgress(true)
      if (!get().live && !this.recovery.goesOn()) this.onEnded()
    })
    v.addEventListener('error', () => this.onVideoError())
    setInterval(() => this.update(), 500)
    // (in step with another device goes by the stream's own clock, which only the page's player tells)
    held.push(() => this.led || this.leads)
    window.addEventListener('pagehide', (e) => {
      this.saveProgress(true)
      this.watch.end()
      if (this.plan) this.endStream(true)
      // Closed or reloaded: say so, or the server keeps the provider's stream for a viewer who may
      // only be out of reach for a moment, and no other device gets it meanwhile
      if (!e.persisted) void this.remote?.close()
    })
  }

  // ---------------------------------------------------------------- Asking for something to play

  private setMedia (m: MediaDetails, token: number) {
    if (token !== this.token) return
    const clean = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined))
    set({ media: { ...get().media, ...clean } })
  }

  /** For a Play button: plays it, or goes to its picture when it is what is being watched already */
  open (item: PlayItem, opts: PlayOptions = {}) {
    const on = watching(get())
    if (on && on.kind === item.kind && itemId(on) === itemId(item)) set({ mode: 'full' })
    else void this.play(item, opts)
  }

  /**
   * Set while this device is the remote of another one: what is picked here plays there (app/remotes.ts). True:
   * it does.
   */
  elsewhere: (item: PlayItem, opts: PlayOptions) => boolean = () => false

  async play (item: PlayItem, opts: PlayOptions = {}) {
    if (!opts.auto && !opts.here && this.elsewhere(item, opts)) return
    if (item.kind === 'catchup' && this.recovery.keepsLess.has(item.channel.sourceId)) {
      const from = laterStart(item.channel, item.from)
      if (from && from < item.programme.stop - 5 * 60_000) this.recovery.begunLater = item = { ...item, from }
    }
    const token = ++this.token
    const prev = get().item
    const same = !!prev && itemId(prev) === itemId(item) && prev.kind === item.kind
    // (the same film again keeps the sound track it has, and the subtitles somebody may have chosen since)
    this.trackKnown = opts.audio !== undefined || (same && this.trackKnown)
    if (!same) this.begun = true
    if (!same) this.burning = null
    if (!same) this.recovery.seen.clear()
    const replaces = this.remote ? { tuner: this.remote.id, viewer: this.remote.viewer } : undefined
    // Something the person asked for, not the player helping itself: every way of playing it is open again
    if (!opts.auto) {
      this.recovery.tried.clear()
      this.recovery.forced = opts.force === 'direct' ? undefined : opts.force
      this.recovery.retries = 0
      this.recovery.fullWaits = 0
      this.recovery.away = false
      this.recovery.resumed = 0
      this.recovery.breaks.reset()
      this.recovery.reported.clear()
      this.recoveries = []
      this.variantTried.clear()
      this.held = false
      this.recovery.reserve = 1.5
      // A film this device has shown no picture of when repackaged: converted straight away
      if (!opts.force && (item.kind === 'movie' || item.kind === 'episode') && convertFirst(itemId(item))) {
        opts = { ...opts, force: 'transcode' }
        this.recovery.tried.add('direct')
        this.recovery.tried.add('remux')
        this.recovery.forced = 'transcode'
      }
    }
    // What this device couldn't keep up with before starts in 720p, unless somebody chose a quality
    if (!same) {
      this.easing.chosen = false
      this.easing.keeps.reset()
      this.easing.eased = !opts.quality && this.easing.mayEase() && tooMuch.has(itemId(item))
      if (this.easing.eased) opts = { ...opts, quality: EASED }
    }
    // (catch-up is asked for anew with every skip: what was found out about its picture is remembered)
    if (item.kind === 'catchup' && !opts.force && this.recovery.unshown.has(item.channel.id)) {
      opts = { ...opts, force: 'transcode' }
      this.recovery.tried.add('transcode')
      this.recovery.forced = 'transcode'
    }
    clearTimeout(this.recovery.retryTimer)
    this.recovery.retryTimer = undefined
    this.skipping.forgetSkips()
    this.saveProgress(true)
    this.over = null
    if (prev) keepPicture(this.video)
    else forgetPicture()
    this.teardown()
    this.startAt = opts.at
    if (item.kind === 'catchup') {
      this.catchupBase = Math.max(0, (item.from - item.programme.start) / 1000)
      if (prev?.kind === 'live' && prev.channel.id === item.channel.id) this.recovery.cameFrom = prev
      // (asked for again from another place, it still came from there)
      else if (prev?.kind !== 'catchup' || !sameThing(prev, item)) this.recovery.cameFrom = null
    }
    set({
      item,
      status: 'loading',
      error: null,
      busy: [],
      engine: '',
      audio: null,
      media: null,
      url: '',
      timeshift: false,
      live: item.kind === 'live',
      position: item.kind === 'catchup' ? this.catchupBase : item.kind === 'live' ? 0 : opts.at ?? 0,
      duration: item.kind === 'catchup' ? (item.programme.stop - item.programme.start) / 1000 : 0,
      bufferStart: 0,
      liveEdge: 0,
      atLive: true,
      reconnecting: 0,
      waiting: false,
      pictured: false,
      width: 0,
      height: 0,
      bitrate: 0,
      playMode: '',
      reason: '',
      audioTracks: [],
      subtitles: [],
      subtitle: same ? get().subtitle : -1,
      serverRecordings: [],
      stills: '',
      stillsOfSeen: false,
      quality: opts.quality ?? (same ? get().quality : ''),
      audioTrack: opts.audio ?? (same ? get().audioTrack : 0),
      ...(opts.lineup ? { lineup: opts.lineup } : {}),
      ...(opts.mode ? { mode: dockOrFull(opts.mode, item) } : {}),
    })
    this.watch.begin(targetOf(item))
    clearTimeout(this.loadTimer)
    if (item.kind === 'live') {
      const group = item.channel.variants?.[0]?.id ?? item.channel.id
      if (group !== this.variantGroup) { this.variantGroup = group; this.variantTried.clear() }
    }
    try {
      // Flicking through channels: nothing is asked for until it is clear which one is meant
      if (opts.settle) {
        await new Promise((r) => setTimeout(r, opts.settle))
        if (token !== this.token) return
      }
      return await this.playServer(item, token, { ...opts, replaces })
    } catch (e) {
      if (token !== this.token) return
      clearTimeout(this.loadTimer)
      const err = e as { code?: string, status?: number, data?: { busy?: PlayerState['busy'] } }
      // Provider full: no point trying other versions of the channel; offer what's already playing
      if (err.code === 'connection_limit') {
        // (it may still be counting the very stream that broke off)
        if (this.recovery.playedLately() && this.recovery.again()) return
        set({
          status: 'error',
          error: errMsg(e),
          busy: (err.data?.busy ?? []).filter((b) => item.kind !== 'live' || b.channelId !== item.channel.id),
        })
        return
      }
      // Locked, and the PIN wasn't entered: that is an answer, not a version that doesn't work
      if (err.code === 'locked') { set({ status: 'error', error: errMsg(e), busy: [] }); return }
      // (the server not answering passes; that something is gone or not allowed doesn't)
      this.recovery.fail(errMsg(e), errMsg(e), !err.status || err.status >= 500, err.code === 'offline')
    }
  }

  /** Never spin forever: if nothing has played after this long, another way, or say so */
  private giveUpAfter (ms: number, item: PlayItem, token: number) {
    clearTimeout(this.loadTimer)
    this.loadTimer = setTimeout(() => {
      if (token !== this.token || get().status !== 'loading') return
      // The provider is full and is being asked again: the server says when it has had enough of that
      if (get().waiting) { this.giveUpAfter(ms, item, token); return }
      // A film the browser took without a word and then never started (an iPhone with a picture it
      // won't show does that): another way of playing it first, an error only when none is left
      if (
        item.kind !== 'live'
        && this.plan
        // (an archive that sends nothing isn't helped by it; only an iPhone doesn't say what is wrong)
        && this.plan.type !== 'ts'
        && this.video.readyState < 2
        && this.recovery.instead(this.currentSeconds(), `nothing played within ${ms / 1000} seconds`)
      ) {
        return
      }
      const why = item.kind === 'live'
        ? `The channel didn't start within ${ms / 1000} seconds. The provider may be slow or the channel offline.`
        : `Nothing has arrived from the server for ${ms / 1000} seconds. The file may be unavailable at the provider, or the server may need ffmpeg to convert it (see Settings → Streaming & recording).`
      // (while nothing answers, this is only the first to have had enough of waiting)
      this.recovery.fail(why, why, true, this.recovery.away)
    }, ms)
  }

  // ---------------------------------------------------------------- Playing: the server decides how

  /** A film or a programme that the TV app's own player plays (ownVideo.ts) */
  film: OwnVideo | null = null
  /** What plays was asked of the server for that player: it may be sent what the page's couldn't play */
  private forOwn = false

  plan: PlayPlan | null = null
  loadTimer: ReturnType<typeof setTimeout> | undefined
  /** 'stream' plans: seconds into the file where the current ffmpeg output starts */
  private streamBase = 0
  /** This player, to the server: a new HLS or catch-up stream for it replaces its last one */
  private readonly lane = Math.random().toString(36).slice(2, 10)
  remote: RemoteTunerSource | null = null

  /** The question to the server that is still open; a newer one drops it, and the server gives up on it too */
  private asking: AbortController | null = null

  private async playServer (item: PlayItem, token: number, opts: PlayOptions & {
    replaces?: { tuner: string, viewer: string }
  }) {
    this.forOwn = item.kind !== 'live' && filmByOwnPlayer(itemId(item))
    const caps = this.forOwn ? ownCaps(clientCaps(this.video)) : clientCaps(this.video)
    const q = get().quality || undefined
    const body: Record<string, unknown> = {
      caps,
      quality: q,
      // (a film just begun says nothing, and the server picks by the settings; after that the track is known)
      audio: this.trackKnown ? get().audioTrack : undefined,
      burn: this.burning ?? undefined,
      force: opts.force,
      replaces: opts.replaces,
      auto: opts.auto || undefined,
      lane: this.lane,
      turn: token,
    }
    if (item.kind === 'live') Object.assign(body, { kind: 'live', id: item.channel.id })
    else if (item.kind === 'movie') Object.assign(body, { kind: 'movie', id: item.movie.id })
    else if (item.kind === 'episode') Object.assign(body, { kind: 'episode', id: item.episode.id })
    else if (item.kind === 'catchup') {
      Object.assign(body, {
        kind: 'catchup',
        id: item.channel.id,
        start: item.programme.start,
        stop: item.programme.stop,
        from: item.from,
        via: item.via,
      })
    } else Object.assign(body, { kind: 'recording', id: item.recording.id })
    set({ recording: null })
    // (what plays it is fetched while the server is asked, not after: it may be the first thing that is played)
    const own = this.forOwn || (item.kind === 'live' && byOwnPlayer(item.channel.id))
    const file = item.kind === 'movie' || item.kind === 'episode'
    if (!file && !nativeHlsOnly() && !own) loadMpegts().catch(() => undefined)
    // something locked asks for the parental PIN first, then plays
    const asking = this.asking = new AbortController()
    const plan = await withUnlock(async () => {
      // (what plays by now has a time limit of its own, which this would take away)
      if (token === this.token) this.giveUpAfter(ANSWER_WAIT, item, token)
      try {
        return await api<PlayPlan>('/api/play', { method: 'POST', json: body, signal: asking.signal })
      } finally {
        // (whoever is typing a PIN may take as long as they like)
        if (token === this.token) clearTimeout(this.loadTimer)
      }
    }, itemTitle(item), asking.signal)
    if (this.asking === asking) this.asking = null
    if (token !== this.token) {
      if (plan.type === 'tuner') {
        api(`/api/tuners/${plan.tuner.id}/viewers/${plan.viewer}`, { method: 'DELETE' }).catch(() => undefined)
      }
      return
    }
    this.plan = plan
    this.giveUpAfter(START_WAIT, item, token)
    set({
      stills: ('stills' in plan && plan.stills) || '',
      stillsOfSeen: 'stillsOfSeen' in plan && !!plan.stillsOfSeen,
    })
    // (what was played of it before, here or elsewhere, the server still has pictures of)
    if ('stillsOf' in plan && plan.stillsOf) for (const [from, to] of plan.stillsOf) this.recovery.seen.add(from, to)
    const resumeAt = this.seekLater ?? opts.at ?? ('resume' in plan ? plan.resume ?? 0 : 0)
    this.seekLater = undefined
    this.startAt = resumeAt
    switch (plan.type) {
      case 'tuner': {
        const src = new RemoteTunerSource(plan.tuner.id, plan.viewer, plan.tuner)
        this.remote = src
        this.source = src
        // Closed captions, where the channel has some: on or off as they were left, on every channel
        if (item.kind === 'live') {
          set({ subtitles: [CAPTIONS], subtitle: captionsOn() ? 0 : -1 })
          if (captionsOn()) this.subs.captions.start()
        }
        src.on('reconnecting', (n: number) => { if (this.remote === src) set({ reconnecting: n }) })
        src.on('connected', () => { if (this.remote === src) set({ reconnecting: 0 }) })
        src.on('fatal', (msg: string, code?: string) => {
          if (this.remote !== src) return
          if (code !== 'connection_limit') {
            // (back after an outage, the provider may go on counting the stream that broke off)
            const away = code === 'unreachable' || (this.recovery.away && code === 'provider_full')
            this.recovery.fail(msg, msg, true, away)
            return
          }
          if (this.recovery.playedLately() && this.recovery.again()) return
          // Provider full: show what's already playing (joining one needs no extra connection)
          clearTimeout(this.loadTimer)
          set({ status: 'error', error: msg, busy: [], waiting: false })
          void api<{ channels: (PlayerState['busy'][number] & { sourceId: string })[] }>('/api/now', {
            quiet: true,
          }).then((n) => {
            const ch = item.kind === 'live' ? item.channel : undefined
            if (get().error === msg) {
              set({ busy: n.channels.filter((c) => (!ch || c.sourceId === ch.sourceId) && c.channelId !== ch?.id) })
            }
          }).catch(() => undefined)
        })
        src.on('stopped', (msg: string) => { if (this.remote === src) this.stoppedByAdmin(msg) })
        // Watching together: the device this one keeps in step with changed channel, and the server ended this
        // one for it. What it plays now is on its way here (app/together.ts); only if nothing comes is this
        // asked for again.
        src.on('moved', () => {
          if (this.remote !== src) return
          set({ status: 'buffering' })
          // (a provider can take a while over giving the other device its channel, and with one stream, asking for
          // the old one meanwhile takes it from there: while this one still goes along, it waits)
          let waits = 8
          const back = () => {
            if (this.remote !== src || get().item !== item) return
            if (this.led && --waits > 0) setTimeout(back, 4000)
            else void this.play(item, { auto: true })
          }
          setTimeout(back, 4000)
        })
        src.on('gone', () => {
          if (this.remote === src && get().item === item) {
            toast('The stream was restarted.')
            void this.play(item, { auto: true })
          }
        })
        const heard = () => {
          if (this.remote !== src) return
          const rec = src.recordings[0]
          // (the same one as a second ago is the same object: the controls draw again for a new one)
          const was = get().recording
          const same = !!rec && !!was && was.id === rec.id && was.until === rec.until && was.title === rec.title
          set({
            waiting: src.waiting,
            serverRecordings: src.recordings,
            recording: !rec || item.kind !== 'live' ? null
              : same ? was
              : { id: rec.id, channelId: item.channel.id, started: rec.started, until: rec.until, title: rec.title },
          })
          const m = src.media
          if (m.videoCodec || m.audioCodec) this.setMedia({ videoCodec: m.videoCodec, audioCodec: m.audioCodec }, token)
          if (m.audioConverted && !get().audio) {
            set({
              audio: {
                codec: (m.sourceAudio as never) ?? 'ac3',
                action: 'convert',
                channels: undefined,
              } as AudioFixInfo,
            })
          }
          // A picture this browser can't decode (HEVC on most): ask the server to convert it
          if (
            m.videoCodec
            && !ownShows(item.kind === 'live' ? item.channel.id : '', m.videoCodec)
            && !caps.video.includes(m.videoCodec === 'hevc' ? 'hevc' : m.videoCodec)
            && /^(hevc|mpeg2video|vc1|av1|vp9)$/.test(m.videoCodec)
            && !get().quality
            && get().item === item
          ) {
            toast(`This channel is ${m.videoCodec.toUpperCase()}, which this player can't show. Converting it on the server…`)
            void this.play(item, { quality: '1080p', auto: true })
          }
        }
        src.on('status', heard)
        // (what is known of a channel that is open already came with the plan)
        heard()
        if (token !== this.token) return
        set({
          engine: 'mpegts.js + server timeshift',
          timeshift: true,
          url: absolute(plan.streamUrl),
          playMode: plan.tuner.profile === 'original' ? 'tuner' : 'transcode ' + plan.tuner.profile,
        })
        // The player reads along from the first byte, also when the channel has sent none yet: it finds the first
        // picture itself. Whether the channel comes at all, the handlers above hear.
        this.startLive(src)
        return
      }
      case 'direct': {
        this.setPlanTracks(plan)
        set({
          engine: this.forOwn ? OWN : 'native (direct from server)',
          url: withToken(plan.url),
          playMode: 'direct',
          reason: plan.reason ?? '',
          duration: plan.duration ?? 0,
        })
        this.load(`${plan.url}?lane=${this.lane}`, resumeAt, plan.audio, plan.audioTracks?.length)
        this.subs.addSubtitleTracks(plan.subtitles ?? [], 0)
        this.placed = false
        // (if something else was started before this one loaded, the jump is not for it)
        const onMeta = () => {
          if (token !== this.token) return
          // (it may have been moved on while it loaded, also one that began at its beginning)
          const to = this.startAt ?? 0
          this.placed = true
          // (the TV app's own player begins there by itself, if the film can be jumped in)
          if (to && !(this.film && Math.abs(this.video.currentTime - to) < 1)) this.seek(to)
          if (to && !opts.at && to === resumeAt) toast(`Resumed at ${fmtDuration(to)}`)
        }
        if (this.video.readyState >= 1) onMeta()
        else this.video.addEventListener('loadedmetadata', onMeta, { once: true })
        await this.safePlay()
        return
      }
      case 'stream': {
        this.setPlanTracks(plan)
        set({
          engine: `server ${plan.mode === 'transcode' ? 'transcoding' : 'remuxing'} (ffmpeg → ${plan.hls ? 'HLS, native player' : this.forOwn ? OWN : 'MP4'})`,
          url: withToken(plan.url),
          playMode: plan.mode,
          reason: plan.reason,
          duration: plan.duration ?? 0,
          ...(item.kind === 'catchup' ? {} : { position: resumeAt }),
        })
        if (plan.mode === 'remux') this.watchForPicture(item, token, plan)
        // Where the stream will really begin (copied video starts on the keyframe before)
        const seq = ++this.seekSeq
        const at = await this.streamStart(Math.max(0, Math.floor(resumeAt)))
        // (moved on in the meantime: that has started it)
        if (token !== this.token || seq !== this.seekSeq) return
        this.streamBase = at
        this.placed = true
        if (item.kind !== 'catchup') set({ position: at })
        this.load(this.streamUrlAt(at))
        this.subs.addSubtitleTracks(plan.subtitles ?? [], at)
        if (resumeAt && !opts.at) toast(`Resumed at ${fmtDuration(resumeAt)}`)
        await this.safePlay()
        return
      }
      case 'ts':
        set({ url: withToken(plan.url), playMode: 'proxy' })
        if (this.forOwn) {
          this.load(plan.url)
          set({ engine: OWN + ' (catch-up)' })
          await this.safePlay()
          return
        }
        await this.playHls(plan.url, !!plan.live, token, true)
        if (token === this.token && item.kind === 'catchup') set({ engine: get().engine + ' (catch-up)' })
        return
      case 'hls':
        set({ url: withToken(plan.url), playMode: 'proxy' })
        if (plan.tuner) void this.followTuner(plan.tuner, token)
        await this.playHls(plan.url, !!plan.live, token)
        if (token !== this.token) return
        this.placed = true
        if (resumeAt) this.video.currentTime = resumeAt
        return
      case 'recording': {
        const fs = new RemoteFileSource(plan.url, plan.size, Math.max(1000, plan.duration * 1000), plan.inProgress)
        this.source = fs
        fs.on('gone', () => {
          if (this.source === fs) this.recovery.fail('This recording is no longer there.', undefined, false)
        })
        // Still being made: the bar grows along with it
        fs.on('grow', () => {
          if (this.source === fs) set({ liveEdge: fs.timeAt(fs.total), duration: fs.timeAt(fs.total) / 1000 })
        })
        set({
          engine: (this.forOwn ? OWN : 'mpegts.js') + ' (recording on the server)',
          timeshift: true,
          live: false,
          bufferStart: 0,
          liveEdge: fs.timeAt(fs.total),
          duration: fs.timeAt(fs.total) / 1000,
          url: withToken(plan.url),
          playMode: 'direct',
        })
        this.startTs(resumeAt ? fs.offsetAt(resumeAt * 1000) : 0)
      }
    }
  }

  /**
   * An iPhone's channel comes as a playlist, which can't say why it isn't there yet. So the server is asked: that
   * the provider is full and is being tried again, or that it won't be had, and why.
   */
  private async followTuner (id: string, token: number) {
    while (token === this.token && get().status === 'loading') {
      try {
        const t = await api<TunerStatus>(`/api/tuners/${id}?since=${Date.now()}`, { quiet: true })
        if (token !== this.token) return
        set({ waiting: !!t.waiting })
      } catch (e) {
        const err = e as { status?: number, code?: string }
        if (token !== this.token || get().status !== 'loading') return
        if (err.status === 410 && err.code !== 'tuner_gone') {
          clearTimeout(this.loadTimer)
          if (err.code === 'stopped') this.stoppedByAdmin(errMsg(e))
          else this.recovery.fail(errMsg(e), errMsg(e), true, err.code === 'unreachable')
          return
        }
      }
      await new Promise((r) => setTimeout(r, 1500))
    }
  }

  private unwatchPicture = () => {}
  /**
   * A repackaged picture that this device won't draw: after PICTURE_WAIT (an iPhone on a home network takes
   * under six seconds) it is converted instead, and remembered for next time.
   */
  private watchForPicture (item: PlayItem, token: number, plan: PlayPlan) {
    const v = this.video
    this.unwatchPicture()
    this.unwatchPicture = whenNoPicture(v, PICTURE_WAIT, () => {
      if (token !== this.token || this.plan !== plan || v.readyState >= 2 || get().status !== 'loading') return
      rememberConvertFirst(itemId(item))
      clearTimeout(this.loadTimer)
      if (!this.recovery.instead(this.currentSeconds(), 'the picture never came')) {
        this.recovery.fail('This device could not show the picture, even converted.')
      }
    })
  }

  private streamUrlAt (t: number) {
    const p = this.plan
    if (p?.type !== 'stream') return ''
    return `${p.url}&t=${Math.round(t * 1000) / 1000}&lane=${p.hls ? this.lane : this.token}`
  }

  /**
   * Where a converted stream asked for at `t` seconds will really start. When the server copies the
   * picture (only the sound or the container is converted) it has to begin on a keyframe, a little
   * before `t`; knowing that keeps the position, and the subtitles, exact.
   */
  private async streamStart (t: number): Promise<number> {
    const p = this.plan
    if (p?.type !== 'stream' || p.mode !== 'remux' || t <= 0) return t
    const m = /^(\/api\/vod\/[^/]+\/[^/]+)\//.exec(p.url)
    if (!m) return t
    try {
      const r = await api<{ t: number }>(`${m[1]}/seekpoint?t=${t}&mode=remux`)
      return typeof r?.t === 'number' && r.t >= 0 && r.t <= t + 1 ? r.t : t
    } catch { return t }
  }
  private seekSeq = 0

  // ---------------------------------------------------------------- Sound and subtitle tracks

  /** Whether the sound track of what plays is known: somebody chose it, or a plan for it said which it plays */
  private trackKnown = false
  /** A film that has just begun: its subtitles are the ones the settings ask for, until somebody chooses */
  private begun = false

  /** What a plan lists, and (for a film just begun) the sound track and subtitles the settings start it with */
  private setPlanTracks (plan: {
    audioTracks?: AudioTrackInfo[], subtitles?: SubtitleInfo[], audio?: number, subtitle?: number
  }) {
    set({
      audioTracks: plan.audioTracks ?? [],
      subtitles: plan.subtitles ?? [],
      ...(this.trackKnown ? {} : { audioTrack: plan.audio ?? 0 }),
      ...(this.begun ? { subtitle: plan.subtitle ?? -1 } : {}),
    })
    this.trackKnown = true
    this.begun = false
  }

  /** Subtitles that are pictures are part of the picture while they show: which of the list, if any */
  private burning: number | null = null

  /**
   * Server: pick a subtitle track (-1 = off). One that is pictures is drawn into the picture by the server, so the
   * film is asked for again from where it is, and again when they are turned off or changed for text.
   */
  setSubtitle (i: number) {
    const s = get()
    // A channel's captions: kept on (or off) for every channel on this device, as a TV's are
    if (s.subtitles[0]?.live) {
      try {
        if (i >= 0) localStorage.setItem(CAPTIONS_KEY, '1'); else localStorage.removeItem(CAPTIONS_KEY)
      } catch { /* storage off or full */ }
      set({ subtitle: i })
      if (i >= 0) this.subs.captions.start(); else this.subs.captions.stop()
      return
    }
    const was = this.burning
    this.begun = false
    this.burning = s.subtitles[i]?.burn ? i : null
    set({ subtitle: i })
    if (this.burning === was || !s.item) { this.subs.applySubtitle(); return }
    const force = this.burning === null && this.recovery.forced === 'transcode' ? this.recovery.forced : undefined
    void this.play(s.item, { audio: s.audioTrack, at: this.currentSeconds(), force, here: true })
  }

  /** Server: switch audio track (re-plays from the current position) */
  setAudioTrack (i: number) {
    const s = get()
    if (!s.item) return
    // (the server repackages it for that by itself, or goes on converting what has to be)
    const force = this.recovery.forced === 'transcode' ? this.recovery.forced : undefined
    void this.play(s.item, { audio: i, at: this.currentSeconds(), force, here: true })
  }

  /** Server: change picture quality (live: a transcoded copy of the channel; files: re-encoded from here) */
  setQuality (q: string) {
    const s = get()
    if (!s.item) return
    // (their choice goes before anything found out here)
    this.easing.eased = false
    this.easing.chosen = true
    tooMuch.drop(itemId(s.item))
    const at = s.item.kind === 'live' ? undefined : this.currentSeconds()
    void this.play(s.item, { quality: q, at, here: true })
  }

  /** The same thing from the same place, asked for again: how this device plays has changed (airplay.tsx) */
  playAnew () {
    const s = get()
    if (!s.item) return
    const at = s.item.kind === 'live' ? undefined : this.currentSeconds()
    void this.play(s.item, { quality: s.quality, at, here: true })
  }

  /** The video is where it was meant to start */
  placed = false
  /** Where that is (seconds); undefined: where the server says it was left */
  startAt: number | undefined

  /**
   * How far into it we are (seconds). Until the video is where it was meant to start its own clock says nothing
   * (0:00, for a film that was to go on at an hour), so then it is that place. Undefined: the server is still being
   * asked, and only it knows.
   */
  currentSeconds (): number | undefined {
    const t = this.video.currentTime
    if (get().item?.kind === 'catchup') return this.catchupBase + t
    if (this.source) return this.ts ? this.ts.playheadTime / 1000 : this.startAt
    if (!this.placed) return this.seekLater ?? this.startAt
    return (this.plan?.type === 'stream' ? this.streamBase : 0) + t
  }

  // ---------------------------------------------------------------- MPEG-TS, HLS, a plain file

  /** Start TS playback at `offset`, snapped back to the previous keyframe for a clean picture. */
  async startTs (offset: number) {
    const source = this.source!
    const token = this.token
    try {
      if (!this.byOwn()) this.mpegtsLib ??= await loadMpegts()
    } catch (e) {
      if (token === this.token) {
        this.recovery.fail("Part of the player didn't load. Check the connection, and try again.", errMsg(e))
      }
      return
    }
    const seq = ++this.tsSeq
    const snapped = await keyframeBefore(source, offset)
    if (token !== this.token || seq !== this.tsSeq || this.source !== source) return
    this.startTsAt(snapped)
  }

  /** Is the channel or the recording that plays for the TV app's own player (ownPlayer.ts)? */
  private byOwn () {
    const { item } = get()
    if (item?.kind === 'live') return !!this.remote && this.source === this.remote && byOwnPlayer(item.channel.id)
    return item?.kind === 'recording' && this.source instanceof RemoteFileSource && filmByOwnPlayer(itemId(item))
  }

  /** What plays with the app's own player has to be the browser's from now on */
  otherPlayer () {
    const { item } = get()
    if (this.film && item && !filmByOwnPlayer(itemId(item))) { this.playAnew(); return }
    const at = this.ts && this.source ? this.ts.playheadTime : undefined
    if (at !== undefined && this.ts instanceof OwnTs && !this.byOwn()) void this.startTs(this.source!.offsetAt(at))
  }

  /** A file, or a stream that comes from its beginning: by the page's video, or the TV app's own player behind it */
  private load (path: string, start = 0, sound = 0, sounds = 0) {
    if (!this.forOwn) { this.video.src = fetchable(path); return }
    this.film?.destroy()
    const film: OwnVideo = this.film = new OwnVideo(this.video, { film: true, path, start, sound, sounds }, {
      onError: (msg, format, status) => this.film !== film || this.ownGaveUp(msg, format, status),
    })
  }

  /** …and that is let go of */
  private unload () {
    this.film?.destroy()
    this.film = null
    this.video.removeAttribute('src')
    this.video.load()
  }

  /** The app's own player has given up on a film. False: that is seen to as for the page's own (onVideoError). */
  private ownGaveUp (msg: string, format: boolean, status: number): boolean {
    const { item, audioTrack: audio } = get()
    if (!item) return true
    const at = this.currentSeconds()
    if (format) {
      // (the page's player has every way of playing it still to try)
      ownFailed(itemId(item), true)
      this.recovery.report("the app's own player gave up", msg)
      if (item.kind === 'catchup') this.recovery.goOn(item, at, 0)
      else void this.play(item, { at, auto: true, force: this.recovery.forced, audio })
      return true
    }
    if (item.kind !== 'catchup' || this.plan?.type !== 'ts') return false
    if (status) this.refused(status, msg)
    else if (!this.recovery.again(this.recovery.breaks.count(at ?? 0))) this.recovery.fail('Stream error: ' + msg)
    return true
  }

  private startTsAt (offset: number) {
    const source = this.source!
    const own = this.byOwn()
    // (it may have been for the app's own player when this was asked for)
    if (!own && !this.mpegtsLib) { void this.startTs(offset); return }
    const mpegts = this.mpegtsLib!
    this.dropTs()
    const discs = (source as RemoteTunerSource).discontinuities
    const token = this.token
    const events: TsPlaybackEvents = {
      onMedia: (m) => this.setMedia(m, token),
      onError: (msg, format) => {
        if (token !== this.token) return
        const { item } = get()
        if (own && format && item) {
          // (the page's player has what is then left to try, a smaller picture or another version included)
          ownFailed(itemId(item), item.kind !== 'live')
          this.recovery.report("the app's own player gave up", msg)
          const at = this.ts ? source.offsetAt(this.ts.playheadTime) : offset
          this.resetMedia()
          void this.startTs(at)
          return
        }
        if (format && this.recovery.instead(this.currentSeconds(), msg)) return
        // Live streams glitch (bad packets, timestamp jumps): restart from where we are a few times before giving up
        const now = Date.now()
        this.recoveries = this.recoveries.filter((t) => now - t < 60_000)
        if (this.recoveries.length < 5) {
          this.recoveries.push(now)
          this.recovery.report('started again after an error', msg)
          // (a little further on each time: what it choked on is right here)
          const at = this.ts
            ? source.offsetAt(this.ts.playheadTime + (source.live ? 1000 : 2000) * (this.recoveries.length - 1))
            : offset
          this.resetMedia()
          void this.startTs(at)
        } else this.recovery.fail(msg)
      },
      onRestart: (at) => { if (token === this.token) { this.resetMedia(); this.startTsAt(at) } },
      onEnded: () => { if (token === this.token) this.onEnded() },
    }
    if (own) this.ts = new OwnTs(this.video, source as RemoteTunerSource | RemoteFileSource, offset, events)
    else {
      // (one exactly where this player begins is what it began for)
      const next = discs ? (pos: number) => discs.find((d) => d > offset && d >= pos) : undefined
      this.ts = new TsPlayback(mpegts, this.video, source, offset, events, next)
    }
    if (source.live) set({ engine: (own ? OWN : 'mpegts.js') + ' + server timeshift' })
    if (source.live) void this.beginLive(token)
    else void this.safePlay()
  }

  /** Live: the picture as soon as there is one, and something in hand while it plays (cushion.ts). */
  private async beginLive (token: number) {
    const { ts, video } = this
    if (!ts) return
    // (the TV's own player has nothing else to do at the start, however weak the device)
    const careful = () => (isLight() && !(ts instanceof OwnTs)) || this.led || this.leads
    const here = () => token === this.token && this.ts === ts
    // (counted from the first picture that is here: a channel that takes its time has none to show before that)
    let first = 0
    while (here() && !(first && mayBegin(ts.bufferedAhead(), Date.now() - first, careful()))) {
      await new Promise((r) => setTimeout(r, 25))
      if (!first && this.video.buffered.length) first = Date.now()
    }
    if (!here()) return
    await this.safePlay()
    const began = Date.now()
    let slower = false
    while (here() && stillFilling(ts.bufferedAhead(), Date.now() - began, careful())) {
      slower = true
      // (kept at its pitch, sound this little slower is cut up, and that is heard: see speed in app/together.ts)
      video.preservesPitch = false
      video.playbackRate = SLOWER
      await new Promise((r) => setTimeout(r, 200))
    }
    if (!slower) return
    video.playbackRate = 1
    video.preservesPitch = true
  }

  private async playHls (url: string, live: boolean, token: number, isTsFallback = false) {
    const native = nativeHlsOnly() && !isTsFallback
    // iPhone: Safari's own HLS player (AirPlay, picture in picture, lock-screen controls), with nothing to load first
    if (native) {
      this.video.src = fetchable(url)
      set({ engine: 'native HLS' })
      await this.safePlay()
      return
    }
    if (isTsFallback && hasMse()) {
      const mpegts = await loadMpegts()
      if (token !== this.token) return
      // MPEG-TS without timeshift (older browsers / no MSE live)
      const mp = this.mp = mpegts.createPlayer({ type: 'mpegts', isLive: live, url }, {
        enableWorker: false,
        lazyLoad: false,
        // (as in TsPlayback: what has come is looked at, not gathered first)
        enableStashBuffer: false,
        autoCleanupSourceBuffer: true,
        // (with what archiveLoader keeps in hand it fits in what a browser has room for)
        autoCleanupMaxBackwardDuration: isLight() ? 25 : 90,
        autoCleanupMinBackwardDuration: isLight() ? 10 : 60,
        customLoader: archiveLoader(mpegts, this.video),
      } as any)
      mp.on(mpegts.Events.ERROR, (type: string, detail: string, info?: { code?: number, msg?: string }) => {
        if (token !== this.token) return
        const format = type === mpegts.ErrorTypes.MEDIA_ERROR && info?.code === NOT_SUPPORTED
        if (format && this.recovery.instead(this.currentSeconds(), info?.msg || detail)) return
        const code = info && info.code! > 0 ? info.code : undefined
        if (type === mpegts.ErrorTypes.NETWORK_ERROR) this.refused(code, `${detail}${code ? ' ' + code : ''}`)
        else if (!this.recovery.again(this.recovery.breaks.count(this.currentSeconds() ?? 0))) {
          this.recovery.fail('Stream error: ' + detail)
        }
      })
      mp.on(mpegts.Events.MEDIA_INFO, (mi: unknown) => this.setMedia(fromMpegts(mi), token))
      mp.attachMediaElement(this.video)
      mp.load()
      set({ engine: 'mpegts.js' })
      await this.safePlay()
      return
    }
    const Hls = await loadHls()
    if (token !== this.token) return
    if (Hls.isSupported()) {
      const hls = this.hls = new Hls({
        enableWorker: true,
        backBufferLength: isLight() ? 20 : live ? 600 : 90,
        maxBufferLength: isLight() ? 20 : 30,
        ...(isLight() ? { maxMaxBufferLength: 30, maxBufferSize: 20e6 } : {}),
      })
      let mediaRetries = 0
      let netRetries = 0
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (token !== this.token || !data.fatal) return
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 2) hls.recoverMediaError()
        else if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries++ < 4) {
          set({ reconnecting: netRetries })
          setTimeout(() => hls.startLoad(), 1000 * netRetries)
        }
        else {
          if (data.response?.code) this.refused(data.response.code, `HTTP ${data.response.code}`)
          else this.recovery.fail(`Playback error (${data.details})`)
        }
      })
      hls.on(Hls.Events.FRAG_LOADED, () => { if (get().reconnecting) set({ reconnecting: 0 }) })
      hls.on(Hls.Events.BUFFER_CODECS, (_e, data: any) => {
        const a = data.audio
          ?? (data.audiovideo
            ? {
              codec: String(data.audiovideo.codec ?? '').split(',').find((c: string) => /mp4a|ac-3|ec-3|opus/i.test(c)),
            }
            : undefined)
        const v = data.video
          ?? (data.audiovideo
            ? {
              codec: String(data.audiovideo.codec ?? '').split(',').find((c: string) =>
                /avc|hvc|hev|av01|vp09/i.test(c)),
            }
            : undefined)
        this.setMedia(
          {
            audioCodec: a?.codec || a?.levelCodec || undefined,
            audioChannels: a?.metadata?.channelCount || undefined,
            videoCodec: v?.codec || v?.levelCodec || undefined,
          },
          token
        )
      })
      const track = () => {
        const t = hls.audioTracks?.[hls.audioTrack]
        this.setMedia(
          {
            audioTracks: hls.audioTracks?.length || undefined,
            audioTrack: t ? (t.name || t.lang || undefined) : undefined,
          },
          token
        )
      }
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, track)
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, track)
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
        const l = hls.levels[d.level]
        if (l?.frameRate) this.setMedia({ fps: Math.round(l.frameRate * 100) / 100 }, token)
      })
      hls.loadSource(url)
      hls.attachMedia(this.video)
      set({ engine: 'hls.js' })
    } else if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.video.src = fetchable(url)
      set({ engine: 'native HLS' })
    } else {
      throw new Error('This browser cannot play this stream format.')
    }
    await this.safePlay()
  }

  /** Seconds into the programme at which the current catch-up URL starts */
  catchupBase = 0

  /** Paused by whoever is watching. What the player starts again by itself then stays paused. */
  private held = false
  /** The next pause is our own doing: the video is being let go of */
  private ours = false
  /** The browser only plays without sound until something is clicked: not a setting to remember */
  private hushed = false
  /** …and nothing has been clicked since: the first click or key brings the sound */
  refusedSound = false
  /** The app wants it silent (silence) */
  private silenced = false

  /** Somebody clicked or pressed a key: a browser that wanted that first now plays with sound */
  private soundAllowed (e: Event) {
    if (!this.refusedSound) return
    // (a click made by a controller may be none to the browser, which then stops a video that gets its sound back)
    const { userActivation } = navigator
    if (userActivation ? !userActivation.hasBeenActive : !e.isTrusted) return
    this.refusedSound = false
    // (silent on purpose just now: `silence` brings the sound back when that is over)
    if (this.silenced) return
    this.hushed = false
    this.video.muted = false
  }

  async safePlay () {
    const token = this.token
    const stays = () => { clearTimeout(this.loadTimer); set({ status: 'paused', waiting: false }) }
    if (this.held) { stays(); return }
    try {
      await this.video.play()
    } catch (e) {
      if ((e as DOMException)?.name !== 'NotAllowedError' || token !== this.token) return
      if (!this.video.muted) {
        this.hushed = true
        this.video.muted = true
        try {
          await this.video.play()
          this.refusedSound = true
          toast('Your browser wanted a click or a key before it plays sound. Press anything to hear it.')
          return
        } catch (again) {
          // (something else was picked meanwhile: that one is to have its sound, or say that it can't)
          if (token !== this.token) { if (this.hushed) this.video.muted = false; return }
          if ((again as DOMException)?.name !== 'NotAllowedError') return
          this.video.muted = false
        }
      }
      // Not at all, then: it is ready, and waits for somebody to press play
      stays()
    }
  }

  // ---------------------------------------------------------------- Controls

  /** It had stopped with an error, and somebody wants it all the same: from where it was */
  tryAgain () {
    const it = get().item
    if (!it) return
    const at = it.kind === 'live' ? undefined : this.currentSeconds()
    if (at === undefined) void this.play(it, { here: true })
    else if (it.kind !== 'catchup') void this.play(it, { at, here: true })
    else {
      const from = programmeFrom(it.programme, it.programme.start + at * 1000, 0)
      void this.play({ ...it, from }, { here: true })
    }
  }

  /**
   * Watching together (app/together.ts): what the person here does to what plays is for both devices. It is
   * offered here first. True: the device this one keeps in step with does it, this one goes along, and nothing
   * is done here.
   */
  person: (did: PersonDid) => boolean = () => false
  /** …and what is played next, and whether an intro is skipped by itself, is for that other device too */
  get led () { return this.follows }
  set led (on: boolean) { this.follows = on; this.otherPlayer() }
  private follows = false

  /** Somebody here picked a place in a film (s): a click on a line, a button that skips a part */
  goTo (to: number) { if (!this.person({ what: 'seek', to })) this.seek(to) }

  /** An iPhone's channel is never jumped nearer to its newest than this (s): with less in hand it stands still */
  spare = SPARE

  // (while it holds still to fill up, the button means pause like any other time)
  // By what the button shows: the video itself also stands still while it is being asked for again
  togglePlay () { this.run(!/playing|buffering/.test(get().status)) }

  /**
   * Play, or pause. Said twice it is the same as once: the video takes a moment to do either (a phone's to begin,
   * close to a second), and whoever goes by what is shown meanwhile must not undo it.
   */
  run (on: boolean) {
    if (!get().item) return
    if (get().status === 'error') { if (on) this.tryAgain(); return }
    this.person({ what: on ? 'play' : 'pause' })
    if (on) {
      if (this.held) this.recovery.resumed = Date.now()
      this.held = false
      if (!this.video.paused || this.recovery.filling) return
      if (!this.video.ended || !this.fromTheTop()) void this.safePlay()
      return
    }
    this.held = true
    if (this.recovery.filling) {
      this.recovery.filling = false
      set({ status: 'paused' })
    } else if (!this.video.paused) this.video.pause()
    // (it is being asked for again: it stays paused when it comes)
    else if (/playing|buffering/.test(get().status)) set({ status: 'paused' })
  }

  /**
   * Play, pressed on what has run to its end. A browser goes back to the beginning by itself, but of a recording or
   * a programme from the archive that is no longer in hand. False: the browser can do it.
   */
  private fromTheTop (): boolean {
    const it = get().item
    if (it?.kind === 'catchup') void this.play({ ...it, from: it.programme.start }, { here: true })
    else if (it?.kind === 'recording' && this.source) {
      set({ position: 0 })
      void this.startTs(0)
    } else return false
    return true
  }

  /** Seek: VOD in seconds; live timeshift in wall-clock ms, recordings in ms from their beginning. */
  seek (to: number) {
    const s = get()
    this.over = null
    if (s.item && (s.item.kind === 'movie' || s.item.kind === 'episode')) {
      // It had stopped, and was about to be asked for again: then right there
      if (this.recovery.retryTimer !== undefined) {
        void this.play(s.item, { at: Math.max(0, to), auto: true, force: this.recovery.forced })
        return
      }
      // The server is still deciding how to play it, or it hasn't got to its place yet: it starts there instead
      if (!this.placed && (!this.plan || this.plan.type === 'direct')) {
        if (this.plan) this.startAt = Math.max(0, to); else this.seekLater = Math.max(0, to)
        set({ position: Math.max(0, to) })
        return
      }
    }
    if (this.plan?.type === 'stream' && s.item?.kind !== 'catchup') {
      const dur = this.plan.duration ?? Infinity
      const target = Math.max(0, Math.min(to, dur - 3))
      const ct = target - this.streamBase
      if (this.inHand(ct)) { this.video.currentTime = ct; return }
      // Outside what's loaded: the server starts a new conversion from there
      this.streamFrom(Math.floor(target))
      return
    }
    if (this.ts && this.source) {
      const target = Math.max(s.bufferStart, Math.min(to, s.liveEdge))
      if (this.source.live) this.behind.moved(target - this.ts.playheadTime, s.liveEdge - target)
      // Within what the browser already has buffered? Then it's instant.
      const delta = (target - this.ts.playheadTime) / 1000
      const ct = this.video.currentTime + delta
      const b = this.video.buffered
      for (let i = 0; i < b.length; i++) {
        if (ct >= b.start(i) + 0.3 && ct <= b.end(i) - 0.3) {
          this.video.currentTime = ct
          this.update()
          return
        }
      }
      this.held = false
      void this.startTs(this.source.offsetAt(target))
      set({ position: target })
      return
    }
    if (s.item?.kind === 'catchup') {
      const item = s.item
      const { start, stop } = item.programme
      const now = Date.now()
      // It is still on, and this is as far as it has got, or further
      if (stop > now && start + to * 1000 > now - NEARLY_NOW) { this.toLive(); return }
      const target = Math.max(0, Math.min(to, (stop - start) / 1000 - 5))
      const ct = target - this.catchupBase
      const b = this.video.buffered
      // (the TV app's own player can't jump in what comes from its beginning, not even a little)
      for (let i = 0; i < b.length && !this.film; i++) {
        if (ct >= b.start(i) && ct <= b.end(i) - 0.5) { this.video.currentTime = ct; return }
      }
      // Archives are addressed by the minute: restart the stream at the new minute
      const from = archiveJump(item.programme, start + s.position * 1000, start + target * 1000)
      if (stop > now && from > now - NEARLY_NOW) this.toLive()
      else void this.play({ ...item, from }, { here: true })
      return
    }
    if (Number.isFinite(this.video.duration)) {
      this.recovery.wanted = Math.max(0, Math.min(to, this.video.duration - 0.5))
      this.video.currentTime = this.recovery.wanted
    } else if (this.plan?.type === 'direct' && s.item) {
      // The browser can't tell how long it is, so it can't jump in it: the server can
      this.recovery.instead(to, 'the file has no index')
    }
  }

  /**
   * Can the video go there by itself? What it has buffered isn't enough: Chrome can't jump in an MP4 that is still
   * being made, and goes to its very beginning instead. (HLS: anything ffmpeg has written can be jumped to.)
   */
  private inHand (to: number) {
    const inside = (r: TimeRanges, end: number) => {
      for (let i = 0; i < r.length; i++) if (to >= r.start(i) && to <= r.end(i) - end) return true
      return false
    }
    const hls = this.plan?.type === 'stream' && this.plan.hls
    return inside(this.video.seekable, hls ? 1 : 0) && (hls || inside(this.video.buffered, 0.5))
  }

  /** Asks for the film anew, from `want` seconds on. `still`: it is paused, and stays so. */
  private streamFrom (want: number, still = false) {
    this.streamBase = want
    this.placed = true
    this.held = still
    set({ position: want, status: still ? 'paused' : 'loading' })
    // Let go of the old stream now. Finding where the new one starts can take a request, and until
    // it answers the old one must not go on counting from the new place (the scrubber and the saved
    // position would be wrong), nor be un-paused. Unloading, unlike pause(), sends no "paused".
    this.unload()
    const token = this.token
    const seq = ++this.seekSeq
    const { item } = get()
    // (what is left of the time it was given before is none of this place's)
    if (!still && item) this.giveUpAfter(START_WAIT, item, token)
    void this.streamStart(want).then((at) => {
      if (token !== this.token || seq !== this.seekSeq) return
      this.streamBase = at
      set({ position: at })
      this.load(this.streamUrlAt(at))
      this.subs.addSubtitleTracks(get().subtitles, at)
      if (!still) void this.safePlay()
    })
  }

  /**
   * The server converts video with another graphics chip from now on: a film that is being converted goes on
   * with it from here. (A channel changes over on the server; anything else isn't converted.)
   */
  convertAnew () {
    const p = this.plan
    if (p?.type !== 'stream' || p.mode !== 'transcode' || get().status === 'error') return
    const at = this.currentSeconds()
    if (at === undefined || at > (p.duration ?? Infinity) - 3) return
    const { item } = get()
    if (item?.kind === 'catchup') { this.recovery.goOn(item, at, 0); return }
    this.streamFrom(at, get().status === 'paused')
  }

  private seekLater: number | undefined

  /** Back or forward by some seconds (skipping.ts) */
  skip (seconds: number) { this.skipping.skip(seconds) }

  /**
   * To a place in what the server keeps. In a channel never nearer to live than it plays well: at its very end there
   * was nothing in hand, and the picture stood still for seconds after every skip forward.
   */
  seekLive (to: number) {
    const s = get()
    const last = s.liveEdge - LIVE_BACK
    if (!this.ts || !this.source?.live || to <= last) { this.seek(to); return }
    if (last > s.position) this.seek(last)
    this.behind.reset()
  }

  skipNow (seconds: number) {
    const s = get()
    if (this.ts) this.seekLive(s.position + seconds * 1000)
    else if (!s.live) this.seek((this.currentSeconds() ?? s.position) + seconds)
  }

  // ---- For watching together (app/together.ts), which steers this player by another device's

  /**
   * What to add to the video's own time to get the place on a clock every device has for this very thing
   * (seconds): the stream's own timestamps for a channel or a recording, the film's for a film. Undefined: there
   * is none (a programme from the archive is a stream of its own on every device, an iPhone's channel can't be
   * read), or not yet.
   */
  sharedBase (): number | undefined {
    const kind = get().item?.kind
    if (!kind) return undefined
    // A programme from the archive: the stream's own timestamps, as for a channel. Whether two devices were sent
    // the same ones is for whoever compares them to find out: some providers count each copy from nought.
    if (kind === 'catchup') {
      const base = timestampBaseOf(this.mp)
      return base === undefined ? undefined : base / 1000
    }
    if (this.source) {
      const base = this.ts?.timestampBase
      return base === undefined ? undefined : base / 1000
    }
    // An iPhone's channel: the playlist dates its segments by the stream's clock, and the phone says what date
    // its time 0 is (none where the server couldn't read the clock, or in another browser)
    if (kind === 'live' && this.plan?.type === 'hls') {
      const at = (this.video as { getStartDate?: () => Date }).getStartDate?.()?.getTime()
      const ours = at !== undefined && Number.isFinite(at) && at >= STREAM_EPOCH && at < STREAM_EPOCH + 3 * 86_400_000
      return ours ? (at - STREAM_EPOCH) / 1000 : undefined
    }
    if (kind === 'live' || !this.placed) return undefined
    return this.plan?.type === 'stream' ? this.streamBase : 0
  }

  /** Where it is at this very moment, as `position` counts: not where it was at the last look */
  placeNow (): number {
    if (this.ts) this.update()
    else if (!get().live) return this.currentSeconds() ?? get().position
    return get().position
  }

  /**
   * Jumps by this many seconds from where the picture is right now, and says nothing on screen. False: there is
   * nothing to jump to (further back than is kept, or ahead of what has come).
   * `opening`: how long it takes to begin when it has to be asked for again (s): from that much further on.
   */
  shift (seconds: number, within = false, opening = 0): 'there' | 'again' | false {
    const s = get()
    if (!s.item) return false
    if (this.ts) {
      const to = this.placeNow() + seconds * 1000
      if (to < get().bufferStart || (this.source?.live && to > get().liveEdge - 1500)) return false
      // In what the browser has, it is there at once. Else the stream is asked for from there (`again`), which
      // takes a moment and begins on the keyframe before: `within` is for whoever would rather wait for it.
      const ct = this.video.currentTime + seconds
      const b = this.video.buffered
      let has = false
      for (let i = 0; i < b.length; i++) has ||= ct >= b.start(i) + 0.3 && ct <= b.end(i) - 0.3
      if (!has && within) return false
      this.seek(to)
      return has ? 'there' : 'again'
    }
    if (s.live) {
      // An iPhone's channel: within what its playlist still lists, and not right at its end, where it runs dry
      const v = this.video
      const sk = v.seekable
      if (this.plan?.type !== 'hls' || !sk.length) return false
      // (as far on as it can be without running dry: whoever leads comes to meet it there)
      const last = Math.max(v.currentTime, sk.end(sk.length - 1) - this.spare)
      // (nor further back than there is anything: as far as that goes, and the rest is waited for)
      const to = Math.max(sk.start(0) + 0.6, Math.min(v.currentTime + seconds, last))
      const goes = to - v.currentTime
      if (goes * seconds <= 0 || Math.abs(goes) < Math.min(1, Math.abs(seconds))) return false
      v.currentTime = to
      return 'there'
    }
    // A film: in what the browser has, else (one for an iPhone) in what the server has made of it
    const v = this.video
    const to = v.currentTime + seconds
    if (this.inHand(to)) {
      v.currentTime = to
      return 'there'
    }
    if (within || !worthAsking(seconds)) return false
    const place = Math.max(0, this.placeNow() + seconds + opening)
    if (this.plan?.type === 'stream' && s.item.kind !== 'catchup') {
      this.streamFrom(Math.min(place, (this.plan.duration ?? Infinity) - 3))
    } else this.seek(place)
    return 'again'
  }

  /** Louder or quieter by a step (keyboard and controller), with a note on screen */
  volumeStep (dir: 1 | -1) {
    const v = this.video
    const next = Math.round(Math.min(1, Math.max(0, (v.muted ? 0 : v.volume) + dir * 0.05)) * 100) / 100
    this.setVolume(next)
    if (next === 0) v.muted = true
    osd(next === 0 ? 'Muted' : `Volume ${Math.round(next * 100)}%`, 'volume', next)
  }

  goLive () { if (!this.person({ what: 'live' })) this.toLive() }

  toLive () {
    this.held = false
    const src = this.remote
    const it = get().item
    if (it?.kind === 'catchup') void this.play({ kind: 'live', channel: it.channel }, { here: true })
    else if (src) this.startLive(src)
    else if (this.plan?.type === 'hls' && nativeHlsOnly()) {
      // iPhone: back to a few segments from the end (right at the end it would run dry and stall)
      const sk = this.video.seekable
      if (sk.length) { this.video.currentTime = Math.max(sk.start(0), sk.end(sk.length - 1) - 6); void this.safePlay() }
    }
  }

  /** Silent for as long as the app wants it, which is no setting to remember; off: as it was */
  silence (on: boolean, was = false) {
    this.silenced = on
    // (a browser that still wants a click first would stop the video for getting its sound back)
    this.hushed = on || (this.refusedSound && !was)
    this.video.muted = on || was || this.refusedSound
  }

  /** (said by a person: from then on it is as they want it) */
  setMuted (m: boolean) { this.refusedSound = false; this.video.muted = m }
  setVolume (v: number) { this.video.volume = Math.min(1, Math.max(0, v)); if (v > 0) this.video.muted = false }
  setMode (mode: PlayerMode) { set({ mode }) }

  /** The volume before it was faded; null when it isn't */
  private fullVolume: number | null = null
  /** Turns the sound down to a part of what it was, or (1) back to it */
  fade (part: number) {
    if (part >= 1) {
      if (this.fullVolume === null) return
      const was = this.fullVolume
      this.fullVolume = null
      this.video.volume = was
      return
    }
    this.fullVolume ??= this.video.volume
    this.video.volume = this.fullVolume * part
  }

  /** The sleep timer (sleep.ts): asked when something has run to its end. True: it ends here, nothing comes next. */
  whenOver: () => boolean = () => false

  private stepped = -Infinity

  /**
   * The next or previous channel in the list. A single step tunes at once; in a run of them each is
   * shown as you pass it, and only the one you stop at is tuned. `held`: the button is being held.
   */
  channelStep (dir: 1 | -1, held = false) {
    const s = get()
    const since = performance.now() - this.stepped
    if (held && since < STEP_HELD) return
    if (s.item?.kind !== 'live') return
    // (watching together: the other device has the list it was picked from, and this one goes along)
    if (this.person({ what: 'channel', by: dir })) { this.stepped = performance.now(); return }
    if (!s.lineup.length) return
    const { channel } = s.item
    const i = s.lineup.findIndex((c) => sameChannel(c, channel))
    // (one that isn't in the list: down begins at its top, up at its end)
    const next = i < 0 ? s.lineup[dir > 0 ? 0 : s.lineup.length - 1]
      : s.lineup[(i + dir + s.lineup.length) % s.lineup.length]
    // (a list of one: the next channel is the one that plays, and asking for it opened its stream again)
    if (!next || sameChannel(next, channel)) return
    this.stepped = performance.now()
    // (here: it is this device's own picture that moves on, also while it is the remote of another)
    const settle = since < STEP_RUN ? { settle: STEP_SETTLE } : {}
    void this.play({ kind: 'live', channel: next }, { here: true, ...settle })
  }

  /** Resolves once the server knows how far it was watched */
  stop (): Promise<void> {
    if (this.plan) this.endStream()
    clearTimeout(this.loadTimer)
    this.watch.end()
    this.skipping.forgetSkips()
    const saved = this.saveProgress(true)
    this.token++
    this.teardown()
    set({
      item: null,
      status: 'idle',
      error: null,
      timeshift: false,
      live: false,
      engine: '',
      audio: null,
      media: null,
      url: '',
      waiting: false,
    })
    return saved
  }

  // ---------------------------------------------------------------- Letting go of what played

  private dropTs () {
    if (!this.video.paused) this.ours = true
    this.ts?.destroy()
    this.ts = null
  }

  /** Clears a media element that hit an error so a new player can attach. */
  resetMedia () {
    if (this.ts) this.dropTs()
    if (this.video.error) this.unload()
  }

  /** Tell the server this player's stream is finished (frees the provider connection now, not when the server
   *  notices it went quiet). Live channels have a way of their own. `beacon` for when the page is going away. */
  private endStream (beacon = false) {
    if (!nativeHlsOnly() && get().item?.kind === 'live') return
    const body = JSON.stringify({ lane: this.lane })
    if (beacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/hls/stop', new Blob([body], { type: 'application/json' }))
      return
    }
    fetch('/api/hls/stop', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined)
  }

  private teardown () {
    this.asking?.abort()
    this.asking = null
    this.unwatchPicture()
    this.dropTs()
    if (this.remote) {
      // A recording of this channel on the server goes on by itself; just leave as a viewer
      void this.remote.close()
      this.remote = null
    }
    if (this.source instanceof RemoteFileSource) this.source.close()
    this.plan = null
    this.streamBase = 0
    this.placed = false
    this.startAt = undefined
    this.recovery.stall.reset()
    this.recovery.filling = false
    this.recovery.wanted = -1
    this.seekLater = undefined
    for (const t of Array.from(this.video.querySelectorAll('track'))) t.remove()
    clearInterval(this.subs.subTimer)
    this.subs.captions.stop()
    this.check.health = { checked: false, startCt: -1 }
    if (this.hls) { try { this.hls.destroy() } catch { /* ignore */ } this.hls = null }
    if (this.mp) {
      try {
        this.mp.unload()
        this.mp.detachMediaElement()
        this.mp.destroy()
      } catch { /* ignore */ }
      this.mp = null
    }
    this.source = null
    this.video.pause()
    this.unload()
  }

  /** Lets go of what plays, but not of where it was: "Try again" goes on from there */
  teardownHere () {
    const { item } = get()
    const at = item?.kind === 'live' ? undefined : this.currentSeconds()
    this.teardown()
    if (at === undefined) return
    if (item?.kind === 'catchup') this.catchupBase = at
    else this.startAt = at
  }

  // ---------------------------------------------------------------- Another version, stopped by an admin, errors

  /** Versions of the current channel that failed (for automatic fallback to the next quality) */
  variantTried = new Set<string>()
  private variantGroup = ''

  /** Play another quality version of the current channel (keeps the list of versions). `auto`: this one doesn't work */
  playVariant (v: Channel, auto = false) {
    const it = get().item
    if (it?.kind !== 'live') return
    // (picked by hand: every stream there is, also those the list it was started from didn't have)
    const every = auto ? [] : streamsOf(get())
    const variants = every.length ? every : it.channel.variants ?? [it.channel]
    if (!auto) this.variantTried.clear()
    // (the guide and the archive are the same for all of them)
    const { epgKey, archiveDays } = it.channel
    void this.play({
      kind: 'live',
      channel: { ...v, variants, epgKey: v.epgKey ?? epgKey, archiveDays: v.archiveDays ?? archiveDays },
    }, { auto, here: true })
  }

  /**
   * A programme from the archive, from another of the channel's versions that keep it: it goes on where it is.
   * (Some providers keep a channel's HD and its FHD apart, and one of the two may be broken or shorter.)
   */
  playArchiveFrom (v: Channel) {
    const s = get()
    const it = s.item
    if (it?.kind !== 'catchup' || it.via === v.id) return
    const at = it.programme.start + Math.max(0, s.position) * 1000
    const from = Math.min(Math.max(it.from, at), it.programme.stop - 1000)
    void this.play({ ...it, via: v.id, from }, { here: true })
  }

  /** An admin stopped what's playing: stop for good (no reconnecting) and say so */
  stoppedByAdmin (message: string) { this.stopWith(message + ' Press play to start it again.') }

  /** Stops for good, and says why where the picture was */
  private stopWith (error: string) {
    clearTimeout(this.loadTimer)
    // (it may just have been about to be asked for again)
    clearTimeout(this.recovery.retryTimer)
    this.recovery.retryTimer = undefined
    this.token++
    this.saveProgress(true)
    this.teardownHere()
    set({ status: 'error', error, busy: [], reconnecting: 0, waiting: false })
  }

  /** Server push: the provider is full, and what this player wants from its archive waits (or no longer) */
  archiveWaits (lane: string, waiting: boolean) {
    if (lane === this.lane && get().item?.kind === 'catchup' && /loading|buffering/.test(get().status)) set({ waiting })
  }

  /** Server push: something this user was playing was stopped */
  onStoppedEvent (ev: {
    kind: 'live' | 'vod' | 'catchup'
    tunerId?: string
    channelId?: string
    itemId?: string
    sourceId?: string
    by: string
    why?: string
  }) {
    const it = get().item
    if (!it || get().status === 'error') return
    const mine = ev.kind === 'live'
      ? (this.remote && ev.tunerId === this.remote.id) || (it.kind === 'live' && it.channel.id === ev.channelId)
      : ev.kind === 'catchup' ? it.kind === 'catchup' && it.channel.sourceId === ev.sourceId
        : ((it.kind === 'movie' && it.movie.id === ev.itemId) || (it.kind === 'episode' && it.episode.id === ev.itemId))
    if (mine && ev.why) this.stopWith(ev.why)
    else if (mine) this.stoppedByAdmin(`${ev.by} stopped this${ev.kind === 'live' ? ' channel' : ''}.`)
  }

  /** The stream wasn't to be had: said in words here, and as it came in the server's log */
  private refused (status: number | undefined, detail: string) {
    if (status === 404 && this.recovery.withoutBeginning(detail)) return
    // The server has waited for a full archive for as long as a browser lets it: once more, as one provider was seen
    // to go on counting a stream for five minutes after it ended
    const it = get().item
    if (status === 458 && it?.kind === 'catchup' && get().waiting && this.recovery.fullWaits++ < 1) {
      void this.play(it, { auto: true })
      return
    }
    const passing = status === undefined || status >= 500 || [409, 429, 458].includes(status)
    this.recovery.fail(refusedInWords(status, get().item?.kind === 'catchup'), detail, passing)
  }

  private onVideoError () {
    const s = get()
    if (!s.item || this.ts || this.hls || this.mp) return // libraries report their own errors
    const err = this.video.error
    if (!err) return
    if (this.recovery.anotherWay(err.code, err.message)) return
    // An iPhone gives up on a programme from the archive sooner than the server does, too
    if (s.waiting && s.item.kind === 'catchup') {
      if (this.recovery.fullWaits++ < FULL_WAITS) { void this.play(s.item, { auto: true }); return }
      this.recovery.fail(refusedInWords(458, true), 'the provider stayed full', false)
      return
    }
    // (an iPhone's own player doesn't say what was answered)
    if (this.recovery.withoutBeginning(err.message || `error ${err.code}`)) return
    // An iPhone gives up on a channel sooner than the server does, which is still asking the provider for it
    if (s.waiting && s.item.kind === 'live') { void this.play(s.item, { auto: true }); return }
    const msgs: Record<number, string> = {
      1: 'Playback was aborted.',
      2: 'A network error interrupted playback.',
      3: "The video could not be decoded. Its picture format (often HEVC/H.265 in 4K versions) probably isn't supported by this browser. Try another version of the title.",
      4: "This browser can't play this file's format, or the server refused the request (expired account, connection limit, or the file is gone).",
    }
    // (a film has been asked for again, and in every other way, by the time it gets here)
    const tried = this.plan?.type === 'direct' || this.plan?.type === 'stream'
    this.recovery.fail(msgs[err.code] || err.message || 'Playback failed.', err.message || `error ${err.code}`, !tried)
  }

  // ---------------------------------------------------------------- The end, and what comes after it

  /** Counts as seen to the end, wherever it stopped (finish) */
  private over: PlayItem | null = null

  /** The credits have started and that was it: seen to the end, on to what comes after it */
  finish () {
    if (this.person({ what: 'episode', by: 1 })) return
    this.over = get().item
    this.saveProgress(true)
    this.onEnded(true)
  }

  /** The next episode is about to begin by itself: may it? (goesOn.ts) */
  mayGoOn: (name: string) => Promise<boolean> = async () => true
  /** What is playing, and how */
  get now () { return get() }

  /** `asked`: somebody said that this was the end, and so what comes next is wanted */
  onEnded (asked = false) {
    const s = get()
    if (this.whenOver() || this.led) return
    // TV layout: the picture in the corner goes when it is over, not stay there on its last frame
    const over = () => { if (isCouch() && get().mode === 'mini') this.stop() }
    if (s.item?.kind === 'recording') {
      void this.recordingAfter(s.item.recording, asked).then((found) => { if (!found) over() })
    }
    else if (s.item?.kind !== 'episode') over()
    else void this.episodeStep(1, !asked).then((found) => { if (!found) over() })
  }

  /** On to the next recording of the same show that wasn't seen yet. False: there is none, or it isn't wanted. */
  private async recordingAfter (recording: Recording, asked: boolean): Promise<boolean> {
    const token = this.token
    const all = await backend.recordings().catch(() => [])
    if (token !== this.token) return true
    const next = nextRecording(all, recording)
    if (!next) return false
    const name = [next.title, next.sub].filter(Boolean).join(' · ')
    if (!asked && !await this.mayGoOn(name)) return token !== this.token
    if (token !== this.token) return true
    toast(`Up next: ${name}`)
    const at = canResume(next.progress) ? next.progress.position : undefined
    void this.play({ kind: 'recording', recording: next }, { here: true, at })
    return true
  }

  /**
   * On to the next episode, or back to the one before. False: there is none, or it isn't wanted (`byItself`: nobody
   * asked for it, so that is looked into).
   */
  async episodeStep (dir: 1 | -1, byItself = false): Promise<boolean> {
    const { item } = get()
    if (item?.kind !== 'episode') return false
    if (this.person({ what: 'episode', by: dir })) return true
    const { episode, series } = item
    const token = this.token
    const eps = await backend.episodes(series.id).catch(() => undefined)
    // Something else was started while the list loaded (or it didn't come): leave it alone
    if (!eps || token !== this.token) return true
    const i = eps.findIndex((e) => e.id === episode.id)
    const next = i < 0 ? undefined : eps[i + dir]
    if (!next) return false
    if (byItself && !await this.mayGoOn(`S${next.season}E${numberOf(next)} ${next.title}`)) return token !== this.token
    if (token !== this.token) return true
    toast(`${dir > 0 ? 'Up next' : 'Back to'}: S${next.season}E${numberOf(next)} ${next.title}`)
    // (here: what ends on this device goes on here. Without it, a phone that was also the TV's remote sent its
    // next episode to the TV, which dropped what it was showing.)
    void this.play({ kind: 'episode', episode: next, series }, { here: true })
    return true
  }

  /** Watch-time tracking for history & stats */
  private watch = new WatchTracker()

  /**
   * Where live TV starts: a few seconds back from the newest the server has (already downloaded there,
   * so it plays at once with a little in hand), or from the first of it on a channel only just tuned.
   * After that each player runs at its own pace: nothing speeds it up, slows it down or moves it to
   * match other devices. "Go live" brings it back here. (Five seconds: enough to sit out a provider
   * hanging up and being called again.)
   */
  startLive (src: RemoteTunerSource) {
    this.behind.reset()
    void this.startTs(Math.max(src.start, src.offsetAt(src.timeAt(src.total) - LIVE_BACK)))
  }

  /** Whether it still counts as live, or somebody has gone back in it */
  private behind = new BehindLive()
  /** Another device keeps in step with this one (app/together.ts): two qualities have two clocks */
  get leads () { return this.followed }
  set leads (on: boolean) { this.followed = on; this.otherPlayer() }
  private followed = false

  private update () {
    const s = get()
    if (!s.item) return
    this.recovery.keepGoing()
    this.watch.tick(!this.video.paused && !this.video.ended && this.video.readyState >= 3)
    if (this.ts && this.source) {
      const live = this.source.live
      if (live) this.ts.settle()
      const edge = live ? (this.remote?.lastDataAt || Date.now()) : this.source.timeAt(this.source.total)
      const start = live ? (this.remote?.startTime ?? edge) : 0
      const pos = this.ts.playheadTime
      // (starting afresh at another place stops the video for a moment too, which is no pause)
      const paused = s.status === 'paused' && this.ts.started
      set({
        position: pos,
        bufferStart: Math.min(start, pos),
        liveEdge: edge,
        atLive: live && this.behind.atLive(Date.now(), paused, edge - pos),
        bitrate: this.remote?.bitrate ?? 0, duration: live ? 0 : edge / 1000,
      })
      if (!live) this.saveProgress()
    } else if (s.item.kind === 'catchup') {
      set({
        position: this.catchupBase + this.video.currentTime,
        duration: (s.item.programme.stop - s.item.programme.start) / 1000,
      })
      if (this.plan?.type === 'ts') this.check.checkServerHealth()
    } else if (this.plan?.type === 'stream') {
      set({ position: this.currentSeconds() ?? s.position, duration: this.plan.duration ?? 0 })
      if (this.plan.mode === 'remux') this.check.checkServerHealth()
      this.saveProgress()
      // (a recording counts in ms: let go of, it stays where it was)
    } else if (!s.live && !this.source && !s.timeshift) {
      set({
        position: this.currentSeconds() ?? s.position,
        duration: Number.isFinite(this.video.duration) && this.video.duration > 0
          ? this.video.duration
          : (this.plan && 'duration' in this.plan ? this.plan.duration ?? 0 : 0),
      })
      this.saveProgress()
      if (this.plan?.type === 'direct') this.check.checkServerHealth()
    }
  }

  private async saveProgress (force = false) {
    const s = get()
    // (until it is at its place there is nothing to keep, least of all 0:00. A recording that plays as it is has its
    // place from its own player.)
    if (!s.item || s.item.kind === 'live' || s.item.kind === 'catchup') return
    if (this.source ? !this.ts?.started : !this.placed) return
    const now = Date.now()
    if (!force && now - this.lastSave < 5000) return
    const dur = this.source ? s.duration : this.plan?.type === 'stream'
      ? this.plan.duration ?? 0
      : (Number.isFinite(this.video.duration) && this.video.duration > 0
        ? this.video.duration
        : (this.plan && 'duration' in this.plan ? this.plan.duration ?? 0 : 0))
    const pos = this.over === s.item ? dur : this.currentSeconds() ?? 0
    if (!Number.isFinite(dur) || dur < 60 || pos < 5) return
    this.lastSave = now
    await backend.saveProgress(
      {
        itemId: itemId(s.item),
        kind: s.item.kind,
        position: pos,
        duration: dur,
        updated: now,
        title: itemTitle(s.item),
      },
      force,
      // (a provider's film: which parts of it have played, for the pictures on the seek bar later on)
      s.stillsOfSeen ? this.recovery.seen.all() : undefined
    )
      .then(() => { if (force) bump(['progress']) }).catch(() => undefined)
  }

}

const currentView = () => (globalThis as { __broadcastrView?: () => string }).__broadcastrView?.()

/**
 * Where the player sits when it isn't full screen. Live TV stays docked at the top of the Live TV
 * page (next to the guide); everything else, on every other page, is a bar along the bottom with
 * what's playing, like Plex.
 */
export function smallMode (
  item: PlayItem | null | undefined = playerStore.get().item,
  view: string | undefined = currentView()
): PlayerMode {
  return (!view || view === 'live') && isTv(item) ? 'dock' : 'mini'
}

/**
 * Out of the big player: what is playing carries on small, wherever that is. Except, in the TV layout,
 * where its small player has no buttons, when there is nothing to carry on with: it has ended or failed.
 */
export function leaveFull () {
  const over = player.video.ended || playerStore.get().status === 'error'
  if (isCouch() && over) player.stop()
  player.setMode(smallMode())
}

/** Closes the video, wherever on the page it is. False when there was none. */
export function closeVideo (): boolean {
  const { item, mode } = playerStore.get()
  if (!item) return false
  // (out of the browser's full screen too, which was for the picture: left on, the next thing played small had a
  // full-screen button that only left it. Not in the TV layout, where the whole app may be full screen.)
  if (mode === 'full' && !isCouch()) leaveScreen()
  void player.stop()
  player.setMode('dock')
  return true
}

/**
 * Starting something: docked when it belongs in the dock, otherwise the big player. In the TV layout always the
 * big one: whoever presses OK on a channel there wants to watch it, and Back is the way to the guide.
 */
function dockOrFull (mode: PlayerMode, item: PlayItem): PlayerMode {
  if (mode !== 'dock') return mode
  return smallMode(item) === 'dock' && !isCouch() ? 'dock' : 'full'
}

export const player = new PlayerController()

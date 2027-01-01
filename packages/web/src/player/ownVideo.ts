// The app's own player (the Android TV app, clients/android: Picture.java), behind the page's one <video>.
//
// While it plays, the video element itself is empty and stands for it: asked where it is, how much is in hand, or to
// pause, it answers for the app's player, and says "playing" and "waiting" when that does. So everything that watches
// the video (recovery.ts, the timeline, the sleep timer …) is none the wiser. The picture is drawn by the TV behind the
// page, which is seen through there (ownPlace.ts); nothing of it passes through the page, which is what makes it
// light enough for a small stick.

import { shell, type OwnPlayer } from '../shell/shell'
import { placing } from './ownPlace'
import { whereNow, type OwnState } from './ownState'
import { captionStore } from './ownCaptions'

export interface OwnEvents {
  /** The stream ended and all of it has been seen: the next byte is this one */
  onEnded?: (at: number) => void
  /**
   * `format`: it can't play this, and trying again won't help; `status`: what the server answered, if it said no.
   * True: it is being seen to, so the video needn't say that it has an error.
   */
  onError: (msg: string, format: boolean, status: number) => boolean | void
  /** Somebody set the video's time: by so many seconds from where it is (a film is jumped in by the app itself) */
  onJump?: (by: number) => void
  /** It has read up to this byte */
  onRead?: (at: number) => void
}

/** On the server: a channel or a recording from this byte (`offset`) on, or a film */
export type OwnStream = { path: string } & ({ offset: number } | {
  film: true
  /** From this second on, with this one of its sound tracks, of so many */
  start: number
  sound: number
  sounds: number
})

const ranges = (from: number, to: number): TimeRanges =>
  ({ length: to > from ? 1 : 0, start: () => from, end: () => to })
/** What the element answers for the app's player meanwhile */
const STANDS_FOR = ['currentTime', 'buffered', 'seekable', 'paused', 'ended', 'seeking', 'readyState', 'videoWidth',
  'videoHeight', 'playbackRate', 'duration', 'error', 'play', 'pause', 'getVideoPlaybackQuality']

let opened = 0

export class OwnVideo {
  private readonly id = ++opened
  private readonly own: OwnPlayer = shell!.ownPlayer!
  private s: OwnState = { stage: 'opening', time: 0, ahead: 0, heard: performance.now(), running: false, rate: 1 }
  private paused = true
  private size = { w: 0, h: 0 }
  private frames = { shown: 0, lost: 0 }
  private saidPlaying = false
  private readonly stops: (() => void)[] = []
  private over = false
  /** A film: how long it is (s; 0: that isn't known), whether it can be jumped in, and the last jump asked for */
  private readonly film: boolean
  private whole = 0
  private seeks = false
  private sought = 0
  private seeking = false
  private error: { code: number, message: string } | null = null
  /** It has said how large and how long it is, and shown a picture */
  private known = false
  private pictured = false

  constructor (private readonly video: HTMLVideoElement, what: OwnStream, private readonly ev: OwnEvents) {
    this.film = 'film' in what
    if ('film' in what) this.s.time = what.start
    this.standIn()
    this.own.say({ do: 'open', id: this.id, ...what })
    this.stops.push(this.own.hear((word) => this.heard(word)), placing(video, this.own, () => this.size))
    const volume = () => this.own.say({ do: 'volume', id: this.id, to: video.muted ? 0 : video.volume })
    video.addEventListener('volumechange', volume)
    this.stops.push(() => video.removeEventListener('volumechange', volume))
    volume()
  }

  destroy () {
    if (this.over) return
    this.over = true
    this.own.say({ do: 'close', id: this.id })
    for (const stop of this.stops) stop()
    for (const name of STANDS_FOR) delete (this.video as unknown as Record<string, unknown>)[name]
    captionStore.set({ text: '' })
  }

  private get time () { return whereNow(this.s, performance.now()) }
  private tell (name: string) { if (!this.over) this.video.dispatchEvent(new Event(name)) }

  private standIn () {
    const is = (name: string, get: () => unknown, set?: (to: never) => void) =>
      Object.defineProperty(this.video, name, { configurable: true, get, set: set ?? (() => {}) })
    is('currentTime', () => this.time, (to: number) => this.jump(to))
    is('buffered', () => ranges(this.time, this.s.time + this.s.ahead))
    is('seekable', () => ranges(0, this.seeks ? this.whole : 0))
    is('paused', () => this.paused)
    is('ended', () => this.s.stage === 'ended')
    is('seeking', () => this.seeking)
    is('readyState', () => (this.s.stage === 'ready' ? 4 : this.known ? 2 : 0))
    is('videoWidth', () => this.size.w)
    is('videoHeight', () => this.size.h)
    is('playbackRate', () => this.s.rate, (to: number) => {
      this.s = { ...this.s, time: this.time, heard: performance.now(), rate: to }
      this.own.say({ do: 'rate', id: this.id, to })
    })
    is('duration', () => (this.film && !this.known ? NaN : this.seeks && this.whole ? this.whole : Infinity))
    is('error', () => this.error)
    is('play', () => () => this.run(true))
    is('pause', () => () => void this.run(false))
    is('getVideoPlaybackQuality', () => () => ({
      totalVideoFrames: this.frames.shown + this.frames.lost, droppedVideoFrames: this.frames.lost, creationTime: 0,
    }))
  }

  private async run (on: boolean) {
    if (this.paused === !on) return
    this.paused = !on
    this.s = { ...this.s, time: this.time, heard: performance.now(), running: on && this.s.stage === 'ready' }
    this.saidPlaying = false
    this.own.say({ do: on ? 'play' : 'pause', id: this.id })
    // (an element says so a moment after it was told, never while it is being told)
    await Promise.resolve()
    if (on) this.goes(); else this.tell('pause')
  }

  /** Somewhere else in it: until the app says that it is there, it is on its way, as a browser's video would be */
  private jump (to: number) {
    if (!this.film) { this.ev.onJump?.(to - this.time); return }
    // (one that can't be jumped in would go to its very beginning)
    if (!this.seeks) return
    const at = Math.max(0, this.whole ? Math.min(to, this.whole) : to)
    this.sought++
    this.seeking = true
    this.saidPlaying = false
    this.s = { ...this.s, stage: 'buffering', time: at, ahead: 0, heard: performance.now(), running: false }
    this.own.say({ do: 'seek', id: this.id, to: at, n: this.sought })
    if (!this.paused) this.tell('waiting')
  }

  /** "playing", once it does */
  private goes () {
    if (this.paused || this.saidPlaying || this.s.stage !== 'ready') return
    this.saidPlaying = true
    this.tell('playing')
  }

  private heard (word: Record<string, any>) {
    if (this.over || word.id !== this.id) return
    if (typeof word.caption === 'string') { captionStore.set({ text: word.caption }); return }
    if (typeof word.error === 'string') {
      const status = Number(word.status) || 0
      if (this.ev.onError(word.error, !!word.format, status) || this.over) return
      // (as a browser has it: 2 is the network, on the way; 4, that there is nothing to be had here)
      this.error = { code: status || !this.known ? 4 : 2, message: word.error }
      this.tell('error')
      return
    }
    // (said before it heard of the last jump)
    if (this.film && (word.sought ?? 0) !== this.sought) return
    const was = this.s.stage
    const stage = word.stage as OwnState['stage']
    this.s = {
      stage, time: word.time, ahead: word.ahead, heard: performance.now(), rate: this.s.rate,
      running: stage === 'ready' && !this.paused,
    }
    this.ev.onRead?.(word.at)
    if (this.film) { this.whole = word.whole; this.seeks = !!word.seeks; this.pictured ||= !!word.first }
    this.frames = { shown: word.shown, lost: word.lost }
    if (word.w !== this.size.w || word.h !== this.size.h) {
      const first = !this.size.w
      this.size = { w: word.w, h: word.h }
      if (!this.film) this.known = true
      if (!this.film || this.known) this.tell(first && !this.film ? 'loadedmetadata' : 'resize')
    }
    if (this.film) this.filmKnown(stage)
    else if (word.first) this.tell('loadeddata')
    if (this.over) return
    if (stage === 'ready') this.goes()
    else if (was === 'ready' && stage === 'buffering' && !this.paused) {
      this.saidPlaying = false
      this.tell('waiting')
    }
    if (stage === 'ended' && was !== 'ended') {
      if (!this.film) { this.ev.onEnded?.(word.at); return }
      this.paused = true
      this.saidPlaying = false
      this.tell('pause')
      this.tell('ended')
    }
  }

  /** A film says what it is once it stands ready where it was to begin: only then is it known if it can be jumped in */
  private filmKnown (stage: OwnState['stage']) {
    if (stage === 'buffering') return
    if (!this.known) { this.known = true; this.tell('loadedmetadata') }
    if (this.seeking) { this.seeking = false; this.tell('seeked') }
    if (this.pictured) { this.pictured = false; this.tell('loadeddata') }
  }
}

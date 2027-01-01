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
  onEnded: (at: number) => void
  /** `format`: it can't play this channel, and trying again won't help */
  onError: (msg: string, format: boolean) => void
  /** Somebody set the video's time: by so many seconds from where it is */
  onJump: (by: number) => void
  /** It has read up to this byte */
  onRead: (at: number) => void
}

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

  /** `path`: on the server, of a stream that is asked for from a byte (`offset`) on */
  constructor (private readonly video: HTMLVideoElement, path: string, offset: number, private readonly ev: OwnEvents) {
    this.standIn()
    this.own.say({ do: 'open', id: this.id, path, offset })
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
    is('currentTime', () => this.time, (to: number) => this.ev.onJump(to - this.time))
    is('buffered', () => ranges(this.time, this.s.time + this.s.ahead))
    is('seekable', () => ranges(0, 0))
    is('paused', () => this.paused)
    is('ended', () => this.s.stage === 'ended')
    is('seeking', () => false)
    is('readyState', () => (this.s.stage === 'ready' ? 4 : this.size.w ? 2 : 0))
    is('videoWidth', () => this.size.w)
    is('videoHeight', () => this.size.h)
    is('playbackRate', () => this.s.rate, (to: number) => {
      this.s = { ...this.s, time: this.time, heard: performance.now(), rate: to }
      this.own.say({ do: 'rate', id: this.id, to })
    })
    is('duration', () => Infinity)
    is('error', () => null)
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

  /** "playing", once it does */
  private goes () {
    if (this.paused || this.saidPlaying || this.s.stage !== 'ready') return
    this.saidPlaying = true
    this.tell('playing')
  }

  private heard (word: Record<string, any>) {
    if (this.over || word.id !== this.id) return
    if (typeof word.caption === 'string') { captionStore.set({ text: word.caption }); return }
    if (typeof word.error === 'string') { this.ev.onError(word.error, !!word.format); return }
    const was = this.s.stage
    const stage = word.stage as OwnState['stage']
    this.s = {
      stage, time: word.time, ahead: word.ahead, heard: performance.now(), rate: this.s.rate,
      running: stage === 'ready' && !this.paused,
    }
    this.ev.onRead(word.at)
    this.frames = { shown: word.shown, lost: word.lost }
    if (word.w !== this.size.w || word.h !== this.size.h) {
      const first = !this.size.w
      this.size = { w: word.w, h: word.h }
      this.tell(first ? 'loadedmetadata' : 'resize')
    }
    if (word.first) this.tell('loadeddata')
    if (stage === 'ready') this.goes()
    else if (was === 'ready' && stage === 'buffering' && !this.paused) {
      this.saidPlaying = false
      this.tell('waiting')
    }
    if (stage === 'ended' && was !== 'ended') this.ev.onEnded(word.at)
  }
}

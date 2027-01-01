// What plays a stream of MPEG-TS, whoever does the work: mpegts.js in the page (TsPlayback.ts), or the Android TV
// app's own player (nativeTs.ts). Here is what the two have in common: what they say, and which moment of the
// channel is on the screen.

import type { ByteSource } from './source'

export interface TsPlaybackEvents {
  onMedia?: (m: import('./mediaInfo').MediaDetails) => void
  /** `format`: it isn't damaged, this browser can't play such a picture or sound at all */
  onError: (msg: string, format?: boolean) => void
  /** Reached a discontinuity (stream reconnected); caller should restart at `offset`. */
  onRestart: (offset: number) => void
  onEnded: () => void
}

/** Seconds of what plays that are in hand from here on */
export function inHand (v: HTMLVideoElement) {
  const b = v.buffered
  for (let i = 0; i < b.length; i++) {
    if (b.start(i) <= v.currentTime + 0.5 && b.end(i) >= v.currentTime) return b.end(i) - v.currentTime
  }
  return b.length ? b.end(b.length - 1) - v.currentTime : 0
}

export abstract class TsEngine {
  /** video.currentTime at the moment the first frame played */
  private baseCurrentTime: number | null = null
  /** The byte it has read up to */
  delivered = 0

  /** `startOffset`: where playback started */
  constructor (
    protected readonly video: HTMLVideoElement,
    protected readonly source: ByteSource,
    readonly startOffset: number
  ) {
    video.addEventListener('playing', this.onPlaying)
  }

  private readonly onPlaying = () => {
    if (this.baseCurrentTime === null) {
      const b = this.video.buffered
      this.baseCurrentTime = b.length ? Math.min(b.start(0), this.video.currentTime) : this.video.currentTime
    }
  }

  bufferedAhead () { return inHand(this.video) }

  private began: number | undefined
  /** The wall time of where it began. The server says so once it has something, which may be after this did begin. */
  private get startTime () {
    if (this.began !== undefined) return this.began
    const at = this.source.timeAt(this.startOffset)
    if (this.source.timed !== false) this.began = at
    return at
  }

  /** Has it shown a picture yet? */
  get started () { return this.baseCurrentTime !== null }

  /** Wall-clock time currently on screen. */
  get playheadTime () {
    if (this.baseCurrentTime === null) return this.startTime
    return this.startTime + this.drift + (this.video.currentTime - this.baseCurrentTime) * 1000
  }

  /**
   * The stream's own timestamp (ms) that the video's time 0 stands for, once that is settled. Every device reads the
   * same bytes, so with it the same frame has the same number everywhere (watching together). Undefined where it
   * can't be read.
   */
  get timestampBase (): number | undefined { return undefined }

  private drift = 0
  /**
   * Live: what a provider left out is closed up (nobody sees a hole), so over an evening of reconnects
   * the clock of what is on screen falls behind the real one. The bytes know better: what was last
   * read has a time of its own, and what is in hand is that much ahead of the screen.
   */
  settle () {
    const ahead = this.bufferedAhead()
    if (this.baseCurrentTime === null || ahead < 0.5 || ahead > 15) return
    const off = this.source.timeAt(this.delivered) - ahead * 1000 - this.playheadTime
    if (Math.abs(off) > 8000) this.drift += off
  }

  destroy () { this.video.removeEventListener('playing', this.onPlaying) }
}

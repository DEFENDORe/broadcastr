// Plays MPEG-TS from a ByteSource (live disk buffer or recording file) using mpegts.js
// with a custom loader. Seeking = rebuilding the player at a new byte offset, which the
// browser handles by starting at the next keyframe.

import type MpegtsLib from 'mpegts.js'
import { isLight } from '../lib/light'
import { fromMpegts } from './mediaInfo'
import type { ByteSource } from './source'
import { TunerGoneError } from './remoteSources'

const READ_CHUNK = 256 * 1024
/** Don't feed more than this many seconds ahead of playback (keeps MSE memory small). */
const MAX_AHEAD_SEC = 20
/** A network that is gone is asked again for this long (ms) before playback is given up */
const PATIENCE = 45_000
/** With this much in hand (s) small pieces are gathered for a moment (ms): each handed on costs a weak device time */
const COMFORTABLE = 1
const GATHER_MS = 120
/** A piece smaller than this (bytes) was all there was: a fast channel is never held up by that */
const SMALL = 48 * 1024
/** The browser's number for "I can't play that" (a DOMException's), as the library passes it on */
export const NOT_SUPPORTED = 9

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

export class TsPlayback {
  private player: MpegtsLib.Player | null = null
  private ctrl = new AbortController()
  /** Offset playback started at */
  readonly startOffset: number
  /** video.currentTime at the moment the first frame played */
  private baseCurrentTime: number | null = null
  delivered = 0
  /** Bytes left out on the way (fallen out of the back of the server's buffer) */
  private skipped = 0

  constructor (
    mpegts: typeof MpegtsLib,
    private video: HTMLVideoElement,
    private source: ByteSource,
    startOffset: number,
    private ev: TsPlaybackEvents,
    nextBoundary: (pos: number) => number | undefined = () => undefined
  ) {
    this.startOffset = startOffset
    const self = this
    const signal = this.ctrl.signal

    // mpegts.js custom loader, reading from our ByteSource
    class BufferLoader extends (mpegts as any).BaseLoader {
      private pos = startOffset
      private failing = 0
      private aborted = false
      constructor (_seekHandler: unknown, _config: unknown) {
        super('broadcastr-buffer-loader')
        this._needStash = false
      }
      static isSupported () { return true }
      async open (_dataSource: unknown, range: { from: number }) {
        this._status = (mpegts as any).LoaderStatus.kBuffering
        let received = 0
        const base = range?.from ?? 0
        // Not always the beginning: when the browser's buffer is full the library stops reading, and
        // later opens a new loader from the byte it had got to
        this.pos = startOffset + base + self.skipped
        while (!this.aborted && !signal.aborted) {
          try {
            while (!this.aborted && !signal.aborted) {
              // Flow control: wait if we're far ahead of playback
              while (!signal.aborted && self.bufferedAhead() > MAX_AHEAD_SEC) await sleep(200)
              if (signal.aborted || this.aborted) return
              // Stream reconnected after this point: timestamps jump, so restart a fresh player there
              const stopAt = nextBoundary(this.pos)
              const limit = stopAt !== undefined ? Math.min(READ_CHUNK, stopAt - this.pos) : READ_CHUNK
              if (stopAt !== undefined && limit <= 0) {
                // (what comes before it has been read, but not yet been seen)
                while (!signal.aborted && !this.aborted && self.bufferedAhead() > 0.25 && !self.stuck()) await sleep(80)
                if (signal.aborted || this.aborted) return
                self.ev.onRestart(stopAt)
                return
              }
              if (this.pos >= self.source.total) {
                // (a recording still being made: there is more to come)
                if (!self.source.live && !self.source.growing) {
                  this._status = (mpegts as any).LoaderStatus.kComplete
                  this._onComplete?.(base, base + received - 1)
                  // (all of it has been read; the last of it has yet to be seen)
                  while (!signal.aborted && self.bufferedAhead() > 0.3 && !self.stuck()) await sleep(200)
                  if (!signal.aborted) self.ev.onEnded()
                  return
                }
                await self.source.waitForData(this.pos, signal)
                continue
              }
              const { data, start } = await self.source.read(this.pos, limit)
              this.failing = 0
              if (!data) {
                // Fell behind the buffer's oldest data: jump forward
                self.skipped += start - this.pos
                this.pos = start
                continue
              }
              if (data.byteLength === 0) { await sleep(50); continue }
              if (this.aborted || signal.aborted) return
              const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
              this._onDataArrival?.(ab, base + received, received + data.byteLength)
              received += data.byteLength
              this.pos += data.byteLength
              self.delivered = this.pos
              if (data.byteLength < SMALL && self.started && self.bufferedAhead() > COMFORTABLE) await sleep(GATHER_MS)
            }
          } catch (e) {
            if (this.aborted || signal.aborted) return
            if ((e as Error).name === 'AbortError') return
            // The stream itself is over (the source says what comes next). Anything else is the network:
            // a phone changing from one transmitter to the next, a server starting again. The picture
            // goes on from what is in hand meanwhile, so ask again for a while, and from the same byte.
            const gone = e instanceof TunerGoneError
            this.failing ||= Date.now()
            if (!gone && Date.now() - this.failing < PATIENCE) {
              await sleep(Math.min(2000, 250 + (Date.now() - this.failing) / 3))
              continue
            }
            this._status = (mpegts as any).LoaderStatus.kError
            if (!gone) self.ev.onError('The connection to the server was lost: ' + (e as Error).message)
            return
          }
        }
      }
      abort () {
        this.aborted = true
        this._status = (mpegts as any).LoaderStatus.kComplete
      }
    }

    this.player = mpegts.createPlayer(
      { type: 'mpegts', isLive: true, url: 'broadcastr-buffer://' + startOffset },
      {
        customLoader: BufferLoader as any,
        enableWorker: false,
        // (the library would gather a quarter of a megabyte before it looks at any of it: at the pace of a live
        // channel, that is most of a second in which the first picture is here and nobody sees it)
        enableStashBuffer: false,
        lazyLoad: false,
        liveBufferLatencyChasing: false,
        autoCleanupSourceBuffer: true,
        // (a rewind further back than this is fetched again: the server has an hour of it)
        autoCleanupMaxBackwardDuration: isLight() ? 15 : 40,
        autoCleanupMinBackwardDuration: isLight() ? 6 : 15,
        fixAudioTimestampGap: true,
      } as any,
    )
    this.player.on(mpegts.Events.MEDIA_INFO, (mi: unknown) => this.ev.onMedia?.(fromMpegts(mi)))
    this.player.on(mpegts.Events.ERROR, (type: string, detail: string, info?: { code?: number, msg?: string }) => {
      if (signal.aborted) return
      const media = type === mpegts.ErrorTypes.MEDIA_ERROR
      // When the browser itself has given up on the video, what the library says is only what came of that
      // ("appendBuffer … error attribute is not null"). The browser's own reason is the one worth knowing.
      const gaveUp = video.error ? ` (the browser: ${video.error.message || `error ${video.error.code}`})` : ''
      this.ev.onError(
        `${media ? 'Playback' : 'Stream'} error: ${info?.msg || detail}${gaveUp}`,
        media && info?.code === NOT_SUPPORTED
      )
    })
    this.player.attachMediaElement(video)
    this.player.load()
    video.addEventListener('playing', this.onPlaying)
  }

  private onPlaying = () => {
    if (this.baseCurrentTime === null) {
      const b = this.video.buffered
      this.baseCurrentTime = b.length ? Math.min(b.start(0), this.video.currentTime) : this.video.currentTime
    }
  }

  bufferedAhead () { return inHand(this.video) }

  private lastTime = { at: 0, time: -1 }
  /** Has the picture stood still for a second and a half, though it should be running? */
  private stuck () {
    const now = performance.now()
    if (this.video.currentTime !== this.lastTime.time || this.video.paused) {
      this.lastTime = { at: now, time: this.video.currentTime }
      return false
    }
    return now - this.lastTime.at > 1500
  }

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
   * The stream's own timestamp (ms) that the video's time 0 stands for, once the library has settled on it.
   * Every device reads the same bytes, so with it the same frame has the same number everywhere (watching
   * together). It is the library's own business, not something it offers: undefined where it can't be read.
   */
  get timestampBase (): number | undefined {
    try {
      const base = (this.player as any)?._transmuxer?._controller?._remuxer?.getTimestampBase?.()
      return typeof base === 'number' && Number.isFinite(base) && base >= 0 ? base : undefined
    } catch {
      return undefined
    }
  }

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

  destroy () {
    this.ctrl.abort()
    this.video.removeEventListener('playing', this.onPlaying)
    const p = this.player
    this.player = null
    if (!p) return
    try { p.pause() } catch { /* ignore */ }
    try { p.unload() } catch { /* ignore */ }
    try { p.detachMediaElement() } catch { /* ignore */ }
    try { p.destroy() } catch { /* ignore */ }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

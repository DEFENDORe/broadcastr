// A Tuner owns ONE connection to a live stream and writes it into a ring buffer on disk.
// Everyone watching that channel reads from the buffer at their own position, so:
//   - two people on the same channel = one provider connection,
//   - pause / rewind are per viewer and never open another connection,
//   - recordings copy from the same buffer.
// Audio browsers can't play (Dolby, DTS, MP2) is converted to AAC by ffmpeg before it's buffered,
// so every viewer and every recording gets the fixed sound.

import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import type { Channel } from '@broadcastr/core/types'
import { placeToStart } from '@broadcastr/core/lib/keyframe'
import { RingBuffer } from './ringbuffer'
import {
  TS, findSync, parsePmt, isVideoCodec, isAudioCodec, soundNeedsFix, firstVideoPts, type PmtStream,
} from './ts'
import { Stitcher } from './stitch'
import { h264Fields } from './fields'
import { CaptionReader, type CaptionEvent } from './captions'
import { ff, spawnFfmpeg, kill, type FfProc } from './ffmpeg'
import { audioAacArgs, CHANNEL_IN } from './encode'
import type { Input } from './inputs'
import { diskSays } from '../disk'
import { HttpError } from '../http/router'
import { passed } from '../net/passed'

/** Captions: read from this much before where a viewer is, to this much after (bytes) … */
const CAPTIONS_BEFORE = 1024 * 1024
const CAPTIONS_AHEAD = 6 * 1024 * 1024
/** … and a viewer's reader is kept this long after it last asked (ms) */
const CAPTIONS_KEPT = 30_000

/** What has come of a channel is looked through again for its table of contents after so long (ms) */
const LOOK_AGAIN = 25
/** Sound that is listed and hasn't come after so long (ms) of the channel isn't waited for any more */
const SOUND_WITHIN = 3000

/** Viewers are counted every five seconds. If that long ago, the computer was asleep, or stood still (ms) */
const ASLEEP = 30_000

/** Why a channel can't be written down, in words */
const cantKeep = (e: unknown) => {
  if ((e as { code?: string }).code === 'ENOSPC') {
    return "The server's disk is full, so there is no room to play this channel."
  }
  return diskSays(e) ?? `The server couldn't write to its disk (${(e as { code?: string }).code ?? 'no reason given'}).`
}

export interface Viewer {
  userId?: string
  userName?: string
  client?: string
  /** Which device it is on (data/devices.ts) */
  device?: string
  /** These two by net/passed.ts */
  lastSeen: number
  /** When it last asked how things are: our own players do every second */
  polled?: number
  /** Open data connections */
  streaming: number
}

export interface TunerOptions {
  id: string
  channel: Channel
  sourceId: string
  profile: string
  input: Input
  bufferDir: string
  bufferBytes: number
  audioFix: 'auto' | 'always' | 'off'
  label: string
  /** Called once when the tuner is gone (the manager drops it, the slot is released) */
  onClose: (t: Tuner) => void
  /** Nobody is watching or recording any more (it stays open for the linger time) */
  onIdle?: (t: Tuner) => void
  /** Turns an input failure into the message viewers see (the manager knows about connection limits) */
  describeError?: (message: string, code?: string) => string
}

export class BehindError extends Error {
  constructor (public behind: number) { super('Fell behind the buffer') }
}

export class Tuner extends EventEmitter {
  readonly id: string
  readonly channel: Channel
  readonly sourceId: string
  readonly profile: string
  readonly started = Date.now()
  readonly buffer: RingBuffer
  status: 'connecting' | 'live' | 'reconnecting' | 'error' | 'closing' = 'connecting'
  error?: string
  errorCode?: string
  /** The provider says all its streams are in use, and is being asked again */
  waiting = false
  /** [wallTimeMs, offset] samples for time ↔ offset mapping */
  private index: [number, number][] = []
  readonly discontinuities: number[] = []
  readonly viewers = new Map<string, Viewer>()
  readonly recordings = new Set<string>()
  bitrate = 0
  lastDataAt = 0
  firstDataAt = 0
  streams: PmtStream[] | null = null
  /** Whether its picture comes as fields, once the stream has said (see `fields`) */
  private fieldsSaid: boolean | undefined
  audioFixed = false
  closed = false

  private carry: Uint8Array | null = null
  private synced = false
  private probeBuf: Uint8Array[] = []
  private probeBytes = 0
  private probeStarted = 0
  private probeLooked = 0
  private probeChecked = 0
  private decided = false
  private fixer: FfProc | null = null
  private fixCarry: Uint8Array | null = null
  /**
   * Carries the provider's clock on over reconnects and jumps (stitch.ts); and the converter's, when it is
   * started again
   */
  private stitcher = new Stitcher()
  private fixStitcher = new Stitcher()
  /** When the converter was last given something, and last gave something back */
  private fixIn = 0
  private fixOut = 0
  private pendingDisc = false
  private lingerTimer: ReturnType<typeof setTimeout> | null = null
  private sweep: ReturnType<typeof setInterval>
  private connections = 0
  reconnects = 0

  constructor (private opts: TunerOptions) {
    super()
    this.setMaxListeners(0)
    this.id = opts.id
    this.channel = opts.channel
    this.sourceId = opts.sourceId
    this.profile = opts.profile
    const bytes = Math.max(16 * 1024 * 1024, opts.bufferBytes)
    try { this.buffer = new RingBuffer(join(opts.bufferDir, opts.id + '.ts'), bytes) } catch (e) {
      throw new HttpError(507, cantKeep(e))
    }
    this.sweep = setInterval(() => this.checkIdle(), 5000)
    this.sweep.unref?.()
    opts.input.start({
      data: (c) => this.onInput(c),
      connected: (fresh) => {
        this.connections++
        this.synced = false
        this.carry = null
        if (this.connections > 1) this.stitcher.reconnected(fresh)
        if (this.status !== 'live') { this.status = this.buffer.total > 0 ? 'live' : 'connecting' }
        this.emit('status')
      },
      waiting: (full) => {
        if (this.waiting === full) return
        this.waiting = full
        this.emit('status')
      },
      reconnecting: (n) => {
        this.reconnects = n
        this.status = 'reconnecting'
        this.emit('status')
      },
      fatal: (msg, code) => this.fail(msg, code),
    })
  }

  private fail (msg: string, code?: string) {
    if (this.closed) return
    this.error = this.opts.describeError?.(msg, code) ?? msg
    this.errorCode = code
    this.waiting = false
    this.status = 'error'
    this.emit('status')
    this.emit('fatal', msg)
    this.close()
  }

  get inputDescription () { return this.opts.input.describe }
  /** Video is converted with something else from now on */
  convertAnew () { this.opts.input.convertAnew?.() }
  get label () { return this.opts.label }

  // ---------------------------------------------------------------- input → buffer

  private onInput (chunk: Uint8Array) {
    let buf = chunk
    if (this.carry) {
      const m = new Uint8Array(this.carry.length + chunk.length)
      m.set(this.carry); m.set(chunk, this.carry.length)
      buf = m
      this.carry = null
    }
    if (!this.synced) {
      if (buf.length < TS * 3) { this.carry = buf; return }
      const at = findSync(buf)
      if (at < 0) { this.carry = buf.slice(buf.length - TS * 2); return }
      buf = buf.subarray(at)
      this.synced = true
    }
    // (a provider that slips in a few bytes of its own, an error page say: find the beat again)
    if (buf[0] !== 0x47) {
      this.synced = false
      this.carry = buf.slice(1)
      return
    }
    const whole = buf.length - (buf.length % TS)
    if (buf.length > whole) this.carry = buf.slice(whole)
    if (!whole) return
    // (the beat was lost somewhere in the middle: look for it again in what comes next)
    if (buf[whole - TS] !== 0x47) { this.synced = false; this.carry = buf.slice(Math.max(0, buf.length - TS * 2)) }
    const packets = this.stitcher.push(buf.subarray(0, whole))
    const change = this.stitcher.change
    if (change) {
      this.accept(packets.subarray(0, change.at))
      this.insideChanged(change.streams)
      this.accept(packets.subarray(change.at))
    } else this.accept(packets)
  }

  private accept (packets: Uint8Array) {
    if (!packets.length) return

    if (!this.decided) {
      // Hold the first data until we know what's in the stream (PMT), at most ~3 s / 6 MB
      if (!this.probeStarted) this.probeStarted = Date.now()
      this.probeBuf.push(packets.slice())
      this.probeBytes += packets.length
      const give = this.probeBytes >= 6 * 1024 * 1024 || Date.now() - this.probeStarted >= 3000
      // Look for the programme table as data arrives, but not on every little chunk
      // (or a moment later: 96 KB of a radio channel take seconds, and everybody waits for this)
      const now = Date.now()
      const early = this.probeBytes - this.probeChecked < 96 * 1024 && now - this.probeLooked < LOOK_AGAIN
      if (!give && early && this.probeChecked > 0) return
      this.probeChecked = this.probeBytes
      this.probeLooked = now
      const joined = Buffer.concat(this.probeBuf)
      const pmt = parsePmt(joined)
      if (!pmt && !give) { this.probeBuf = [joined]; return }
      this.decide(pmt)
      this.probeBuf = []
      this.feed(joined)
      return
    }
    this.feed(packets)
  }

  private decide (pmt: PmtStream[] | null) {
    this.decided = true
    this.streams = pmt
    this.fieldsSaid = undefined
    const mode = this.opts.audioFix
    // Without ffmpeg the sound is passed on as it is (it plays in VLC and most apps, if not in every browser)
    const fix = !ff().ok
      ? false
      : mode === 'always' || (mode === 'auto' && soundNeedsFix(pmt ?? []))
    if (fix && this.profile === 'original') { this.audioFixed = true; this.restartFixer() }
    this.emit('status')
  }

  /**
   * The provider's stream has something else in it from here on: another codec, the sound gone or come
   * back. Players have to start afresh there, and whether the sound needs converting is asked again.
   */
  private insideChanged (streams: PmtStream[]) {
    if (!this.decided) return
    this.pendingDisc = true
    const was = this.fixer
    this.fixer = null
    this.audioFixed = this.soundless = this.heard = false
    this.missed = 0
    kill(was)
    this.decide(streams)
  }

  /** Whether any of the sound its table lists has come, for how long (ms) none did, and whether it is left out now */
  private heard = false
  private missed = 0
  private missedAt = 0
  private soundless = false
  /**
   * Some channels list a sound track and never send it. Players and ffmpeg wait for what is listed before they show
   * anything, so there was no picture at all: after a while the picture goes out alone, until there is sound.
   */
  private listen (packets: Uint8Array) {
    if (this.heard || this.profile !== 'original' || !ff().ok) return
    const streams = this.streams ?? []
    const sound = streams.filter((s) => isAudioCodec(s.codec)).map((s) => s.pid)
    if (!sound.length || !streams.some((s) => isVideoCodec(s.codec))) return
    for (let i = 0; i + TS <= packets.length; i += TS) {
      if (!sound.includes(((packets[i + 1] & 31) << 8) | packets[i + 2])) continue
      this.heard = true
      if (this.soundless) this.insideChanged(streams)
      return
    }
    // (only while something comes: a provider that is silent for a moment sends no picture either)
    const now = Date.now()
    if (this.missedAt) this.missed += Math.min(500, now - this.missedAt)
    this.missedAt = now
    if (this.soundless || this.missed < SOUND_WITHIN) return
    this.soundless = this.audioFixed = this.pendingDisc = true
    this.restartFixer()
  }

  private feed (packets: Uint8Array) {
    this.listen(packets)
    if (this.fixer) {
      const pipe = this.fixer.stdin
      const now = Date.now()
      // (nothing came in for a while, so nothing could come out)
      if (now - this.fixIn > 2000) this.fixOut = now
      // It has been given sound and pictures for ten seconds and given nothing back: start another
      if (this.fixIn && now - this.fixOut > 10_000 && now - this.fixIn < 2000) {
        this.fixOut = now
        this.restartFixer()
        return
      }
      this.fixIn = now
      // (one that has stopped reading must not fill the server's memory)
      if (pipe && !pipe.destroyed && pipe.writableLength < 64 * 1024 * 1024) pipe.write(packets)
      return
    }
    this.store(packets)
  }

  /** ffmpeg: copy video, convert audio to AAC. Restarted on each new upstream connection. */
  private restartFixer () {
    if (!this.audioFixed || this.closed) return
    const old = this.fixer
    this.fixCarry = null
    let p: FfProc
    try {
      p = spawnFfmpeg([
        ...CHANNEL_IN, '-map', '0:v?', '-c:v', 'copy',
        ...(this.soundless ? [] : ['-map', '0:a:0?', ...audioAacArgs('192k')]),
        '-f', 'mpegts', '-mpegts_flags', '+resend_headers', 'pipe:1',
      ], { label: this.opts.label + ' (audio → AAC)', kind: 'audio' }, true)
    } catch (e) {
      // This runs inside the input's data handler: an error thrown here would look like a dropped
      // connection and be retried against the provider. Carry on with the sound as it is.
      this.audioFixed = false
      this.fixer = null
      kill(old)
      this.emit('status')
      return
    }
    p.stdin!.on('error', () => undefined)
    p.stdout.on('data', (d: Buffer) => {
      if (this.fixer !== p) return
      let buf: Uint8Array = d
      if (this.fixCarry) {
        const m = new Uint8Array(this.fixCarry.length + d.length)
        m.set(this.fixCarry)
        m.set(d, this.fixCarry.length)
        buf = m
        this.fixCarry = null
      }
      const whole = buf.length - (buf.length % TS)
      if (buf.length > whole) this.fixCarry = buf.slice(whole)
      this.fixOut = Date.now()
      if (whole) this.store(this.fixStitcher.push(buf.subarray(0, whole)))
    })
    p.on('exit', () => {
      if (this.fixer === p && !this.closed) {
        // Converter died on its own (bad input): start a fresh one
        setTimeout(() => { if (this.fixer === p && !this.closed) this.restartFixer() }, 500).unref?.()
      }
    })
    this.fixer = p
    this.fixOut = Date.now()
    if (this.buffer.total > 0) this.fixStitcher.reconnected(true)
    if (old) kill(old)
  }

  private store (data: Uint8Array) {
    if (this.closed || !data.length) return
    // (nothing was handed out before it: nobody has to start afresh)
    if (this.pendingDisc && this.buffer.total > 0) this.discontinuities.push(this.buffer.total)
    this.pendingDisc = false
    const now = Date.now()
    // Anchor the time index at the very first byte, so every offset in the buffer maps to a real time
    if (!this.index.length) this.index.push([now, this.buffer.total])
    try {
      this.buffer.append(data)
    } catch (e) {
      // (thrown on, it would pass for a lost connection, and the provider be called again and again)
      this.fail(cantKeep(e))
      return
    }
    if (!this.firstDataAt) this.firstDataAt = now
    this.lastDataAt = now
    const total = this.buffer.total
    const last = this.index[this.index.length - 1]
    if (!last || now - last[0] >= 250) {
      this.index.push([now, total])
      const start = this.buffer.start
      while (this.index.length > 2 && this.index[1][1] < start) this.index.shift()
      while (this.discontinuities.length && this.discontinuities[0] < start) this.discontinuities.shift()
      // Bitrate over the last ten seconds: the oldest index point inside that window is at most
      // forty steps back (this used to search the whole index, an hour long, on every chunk)
      let i = this.index.length - 1
      while (i > 0 && now - this.index[i - 1][0] <= 10_000) i--
      const ref = this.index[i]
      if (now - ref[0] > 1000) this.bitrate = (total - ref[1]) / ((now - ref[0]) / 1000)
    }
    if (this.status !== 'live') {
      this.status = 'live'
      this.reconnects = 0
      this.emit('status')
    }
    this.emit('data')
  }

  // ---------------------------------------------------------------- reading

  get total () { return this.buffer.total }
  get start () { return this.buffer.start }

  timeAt (offset: number) {
    const idx = this.index
    if (!idx.length) return Date.now()
    if (offset <= idx[0][1]) return idx[0][0] - (idx[0][1] - offset) / Math.max(1, this.bitrate) * 1000
    let lo = 0, hi = idx.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (idx[mid][1] <= offset) lo = mid; else hi = mid - 1 }
    const a = idx[lo], b = idx[lo + 1]
    if (!b) return a[0]
    return a[0] + (b[0] - a[0]) * ((offset - a[1]) / Math.max(1, b[1] - a[1]))
  }

  offsetAt (time: number) {
    const idx = this.index
    let off: number
    if (!idx.length) off = 0
    else if (time <= idx[0][0]) off = idx[0][1]
    else if (time >= idx[idx.length - 1][0]) off = idx[idx.length - 1][1]
    else {
      let lo = 0, hi = idx.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (idx[mid][0] <= time) lo = mid; else hi = mid - 1 }
      const a = idx[lo], b = idx[lo + 1]
      off = a[1] + (b[1] - a[1]) * ((time - a[0]) / Math.max(1, b[0] - a[0]))
    }
    off = Math.max(this.buffer.start, Math.min(this.buffer.total, off))
    return off - (off % TS)
  }

  get startTime () { return this.timeAt(this.buffer.start + TS * 100) }

  /** Moves an offset back to the closest preceding keyframe (searching up to ~6 MB). */
  keyframeBefore (offset: number, maxBack = 6 * 1024 * 1024) {
    offset -= offset % TS
    const from = Math.max(this.buffer.start, offset - maxBack)
    const span = offset - from
    if (span <= 0) return offset
    const { data } = this.buffer.read(from, span + TS)
    if (!data) return offset
    const idx = placeToStart(data, Math.floor(span / TS))
    return idx >= 0 ? from + idx * TS : offset
  }

  /** The stream's own time (ms) of the first picture that begins at or after this place in the buffer */
  videoPtsAt (offset: number): number | undefined {
    if (offset < this.buffer.start) return undefined
    const { data } = this.buffer.read(offset - offset % TS, 2 * 1024 * 1024)
    return data?.length ? firstVideoPts(data) : undefined
  }

  /**
   * Does its H.264 picture come as fields (interlaced)? It says so with each keyframe, so the last seconds
   * are looked through, until it has. Undefined: it isn't H.264, or has only just begun and hasn't said yet.
   * Null: seconds of it say nothing, so there is no use in waiting.
   */
  fields (): boolean | null | undefined {
    if (this.fieldsSaid !== undefined || this.mediaSummary().videoCodec !== 'h264') return this.fieldsSaid
    const span = 6 * 1024 * 1024
    const { data } = this.buffer.read(Math.max(this.buffer.start, this.buffer.total - span), span)
    this.fieldsSaid = data?.length ? h264Fields(data) : undefined
    return this.fieldsSaid ?? (this.buffer.total >= span ? null : undefined)
  }

  /** Who reads its captions: a reader each, with how far it has read (see `captions`) */
  private captionReaders = new Map<string, { reader: CaptionReader, from: number, at: number, used: number }>()

  /**
   * The closed captions around the moment a viewer is watching (`time`, as the buffer counts it), a stretch more
   * each time it is asked: what is on the caption screen, and from which of the stream's own times. Read out of
   * the pictures in the buffer (captions.ts), so nothing is opened for it. Undefined: its picture is of a kind
   * that carries none that can be read here.
   */
  captions (key: string, time: number): CaptionEvent[] | undefined {
    const now = Date.now()
    for (const [k, r] of this.captionReaders) if (now - r.used > CAPTIONS_KEPT) this.captionReaders.delete(k)
    const want = this.offsetAt(time)
    let r = this.captionReaders.get(key)
    // Elsewhere than it has read (just begun, a skip, or the buffer has moved on past it): afresh, a little before
    if (!r || want < r.from || want > r.at + CAPTIONS_AHEAD * 2 || r.at < this.buffer.start) {
      let from = Math.max(this.buffer.start, want - CAPTIONS_BEFORE)
      from -= from % TS
      const { data } = this.buffer.read(from, 1024 * 1024)
      const video = (data?.length ? parsePmt(data) : null)?.find((s) => isVideoCodec(s.codec))
      if (!video || !['h264', 'hevc', 'mpeg2video'].includes(video.codec)) return undefined
      r = { reader: new CaptionReader(video.pid, video.codec), from, at: from, used: now }
      this.captionReaders.set(key, r)
    }
    r.used = now
    const out: CaptionEvent[] = []
    const to = Math.min(this.buffer.total, want + CAPTIONS_AHEAD)
    while (r.at < to) {
      const { data } = this.buffer.read(r.at, Math.min(1024 * 1024, to - r.at))
      if (!data?.length) break
      out.push(...r.reader.push(data))
      r.at += data.length
    }
    return out
  }

  /** A good place to start watching live: the keyframe before (edge - lagMs) */
  liveOffset (lagMs = 1500) {
    return this.keyframeBefore(this.offsetAt(Date.now() - lagMs))
  }

  nextDiscontinuity (pos: number) { return this.discontinuities.find((d) => d > pos) }

  waitData (signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed) return resolve()
      const done = () => { cleanup(); resolve() }
      const abort = () => { cleanup(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
      const cleanup = () => {
        this.off('data', done)
        this.off('closed', done)
        signal?.removeEventListener('abort', abort)
      }
      this.once('data', done)
      this.once('closed', done)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  /** Bytes from `offset` onward, as they arrive. Throws BehindError if the reader falls out of the buffer. */
  async * readFrom (offset: number, signal?: AbortSignal, opts: {
    stopAtDiscontinuity?: boolean
    chunk?: number
  } = {}): AsyncGenerator<Buffer> {
    let pos = offset
    while (!signal?.aborted) {
      let max = opts.chunk ?? 256 * 1024
      if (opts.stopAtDiscontinuity) {
        // (one exactly where the reader began is where it began: it stops at the next)
        const d = this.nextDiscontinuity(offset)
        if (d !== undefined) { if (d <= pos) return; max = Math.min(max, d - pos) }
      }
      const { data, start } = this.buffer.read(pos, max)
      if (!data) throw new BehindError(start)
      if (data.length) {
        pos += data.length
        yield data
        continue
      }
      if (this.closed) return
      await this.waitData(signal)
    }
  }

  /** What the client needs to map time ↔ offset (only index samples newer than `since`) */
  statusInfo (since = 0) {
    const index = since
      ? this.index.filter((s) => s[0] > since)
      : this.index.filter((_, i, a) => i % 4 === 0 || i === a.length - 1)
    return {
      id: this.id,
      channelId: this.channel.id,
      profile: this.profile,
      status: this.status,
      error: this.error,
      errorCode: this.errorCode,
      waiting: this.waiting || undefined,
      start: this.buffer.start,
      total: this.buffer.total,
      startTime: this.startTime,
      lastDataAt: this.lastDataAt,
      bitrate: Math.round(this.bitrate),
      index,
      discontinuities: this.discontinuities,
      reconnects: this.reconnects,
      media: this.mediaSummary(),
    }
  }

  mediaSummary () {
    const v = this.streams?.find((s) => isVideoCodec(s.codec))
    const a = this.streams?.filter((s) => isAudioCodec(s.codec)) ?? []
    return {
      videoCodec: v?.codec,
      audioCodec: this.audioFixed ? 'aac' : a[0]?.codec,
      sourceAudio: a[0]?.codec,
      audioTracks: a.length || undefined,
      audioConverted: this.audioFixed || undefined,
      transcoded: this.profile !== 'original' ? this.profile : undefined,
    }
  }

  // ---------------------------------------------------------------- viewers & lifetime

  addViewer (id: string, v: {
    userId?: string
    userName?: string
    client?: string
    device?: string
    streaming?: boolean
  }) {
    const cur = this.viewers.get(id)
    const { streaming: _s, ...info } = v
    const next: Viewer = {
      ...(cur ?? { streaming: 0 }),
      ...info,
      lastSeen: passed(),
      streaming: cur?.streaming ?? 0,
    } as Viewer
    this.viewers.set(id, next)
    this.cancelLinger()
    return next
  }

  /** A data connection opened / closed for this viewer */
  streamOpened (id: string, info: { userId?: string, userName?: string, client?: string, device?: string }) {
    const v = this.addViewer(id, info)
    v.streaming++
  }
  streamClosed (id: string) {
    const v = this.viewers.get(id)
    if (v) { v.streaming = Math.max(0, v.streaming - 1); v.lastSeen = passed() }
    this.checkIdle()
  }

  /** A player of ours asks how things are: it is there */
  polled (id: string, info: { userId?: string, userName?: string, client?: string, device?: string }) {
    this.addViewer(id, info).polled = passed()
  }

  /**
   * One of a player's connections has ended. Whoever has none left has gone, except that our own players go from
   * one to the next (a rewind, a fresh start): one that still asks how things are is given a moment to.
   */
  streamLeft (id: string) {
    this.streamClosed(id)
    const v = this.viewers.get(id)
    if (!v || v.streaming > 0) return
    if (!v.polled) { this.removeViewer(id); return }
    const at = passed()
    setTimeout(() => {
      const now = this.viewers.get(id)
      if (now && now.streaming === 0 && (now.polled ?? 0) <= at) this.removeViewer(id)
    }, 3000).unref?.()
  }

  removeViewer (id: string) { this.viewers.delete(id); this.checkIdle() }

  get viewerCount () {
    let n = 0
    for (const [k] of this.viewers) if (!k.startsWith('derived:')) n++
    return n
  }
  get idle () { return this.viewers.size === 0 && this.recordings.size === 0 }

  /** Drop viewers that stopped polling; close after the linger time when nobody is left. */
  private checkIdle () {
    const now = passed()
    // (nobody could ask for anything meanwhile: those who were on it are given their time again from here)
    if (now - this.counted > ASLEEP) for (const v of this.viewers.values()) v.lastSeen = now
    this.counted = now
    for (const [id, v] of this.viewers) {
      // (a TV that lost its power never closes its connection: that it stopped asking how things are tells)
      if ((v.streaming === 0 || v.polled) && now - Math.max(v.lastSeen, v.polled ?? 0) > 75_000) this.viewers.delete(id)
    }
    if (this.idle && !this.lingerTimer && !this.closed) {
      this.lingerTimer = setTimeout(() => { this.lingerTimer = null; if (this.idle) this.close() }, this.linger * 1000)
      this.lingerTimer.unref?.()
      this.opts.onIdle?.(this)
    }
  }
  linger = 20
  private counted = passed()
  private cancelLinger () { if (this.lingerTimer) { clearTimeout(this.lingerTimer); this.lingerTimer = null } }

  close () {
    if (this.closed) return
    this.closed = true
    this.status = 'closing'
    this.cancelLinger()
    clearInterval(this.sweep)
    this.opts.input.stop()
    kill(this.fixer)
    this.fixer = null
    this.emit('closed')
    // Give readers a moment to drain what they're writing before the file goes away
    setTimeout(() => this.buffer.close(), 2000).unref?.()
    this.opts.onClose(this)
  }
}

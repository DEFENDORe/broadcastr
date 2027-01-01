// Byte sources backed by the server, for the MPEG-TS playback engine (TsPlayback):
//   RemoteTunerSource  a live channel's shared buffer on the server (pause/rewind per viewer)
//   RemoteFileSource   a recording (byte ranges; grows while it's still being recorded)

import { EventEmitter } from '@broadcastr/core/lib/emitter'
import type { ByteSource } from './source'
import type { TunerStatus } from '@broadcastr/core/play'
import { api } from '../backend/http'

const TS = 188

export class TunerGoneError extends Error {}

/** A channel is open once the server has this much of it (bytes): until then it is asked more often how it is */
const OPENED = 96_000

export class RemoteTunerSource extends EventEmitter implements ByteSource {
  readonly live = true
  start = 0
  total = 0
  bitrate = 0
  lastDataAt = 0
  /**
   * How far the server's clock is ahead of this device's (ms), going by when it last had something. Every time here
   * is the server's: with this device's own mixed in, one two minutes slow couldn't go back ten seconds.
   */
  private ahead = -Infinity
  private serverNow () { return Date.now() + (Number.isFinite(this.ahead) ? this.ahead : 0) }
  startTimeAt = 0
  get timed () { return this.index.length > 0 }
  readonly discontinuities: number[] = []
  status: TunerStatus['status'] = 'connecting'
  error?: string
  errorCode?: string
  /** The provider says all its streams are in use, and is being asked again */
  waiting = false
  media: TunerStatus['media'] = {}
  /** Recordings running on this channel (anyone's) */
  recordings: { id: string, title: string, started: number, until: number }[] = []
  private index: [number, number][] = []
  private poll: ReturnType<typeof setTimeout> | undefined
  private readonly made = Date.now()
  private closed = false
  private waiters = new Set<() => void>()
  private stream: {
    pos: number
    ctrl: AbortController
    reader: ReadableStreamDefaultReader<Uint8Array>
    pending: Uint8Array | null
    done: boolean
  }
    | null = null

  /** Where the app's own player reads it (ownTs.ts) */
  get url () { return `/api/tuners/${this.id}/stream?v=${this.viewer}` }

  constructor (readonly id: string, readonly viewer: string, initial: TunerStatus) {
    super()
    this.apply(initial, true)
    this.askAgain()
  }

  /** Every second; a channel that is only just being opened more often, as it may be refused, or have to wait */
  private askAgain () {
    const opening = this.status !== 'error' && !this.waiting && this.total < OPENED && Date.now() - this.made < 10_000
    this.poll = setTimeout(() => void this.refresh().finally(() => { if (!this.closed) this.askAgain() }),
      opening ? 400 : 1000)
  }

  private apply (st: TunerStatus & { recordings?: RemoteTunerSource['recordings'] }, full = false) {
    this.start = st.start
    this.total = Math.max(this.total, st.total)
    this.bitrate = st.bitrate
    this.lastDataAt = st.lastDataAt
    if (st.lastDataAt) this.ahead = Math.max(this.ahead, st.lastDataAt - Date.now())
    this.startTimeAt = st.startTime
    const prev = this.status
    this.status = st.status
    this.error = st.error
    this.errorCode = st.errorCode
    this.waiting = !!st.waiting
    this.media = st.media ?? {}
    if (st.recordings) this.recordings = st.recordings
    if (full) this.index = [...st.index]
    else {
      const last = this.index[this.index.length - 1]?.[0] ?? 0
      for (const s of st.index) if (s[0] > last) this.index.push(s)
    }
    while (this.index.length > 2 && this.index[1][1] < this.start) this.index.shift()
    this.discontinuities.length = 0
    this.discontinuities.push(...st.discontinuities)
    if (prev !== st.status) {
      if (st.status === 'reconnecting') this.emit('reconnecting', st.reconnects || 1)
      if (st.status === 'live' && prev === 'reconnecting') this.emit('connected')
    }
    this.emit('status')
    this.wake()
  }

  private polling: Promise<void> | null = null
  private refresh (): Promise<void> {
    if (this.closed) return Promise.resolve()
    return this.polling ??= this.ask().finally(() => { this.polling = null })
  }

  /** The server's word as of now, not from a question that was already on its way */
  private async upToDate () { await this.polling; await this.refresh() }

  private async ask () {
    try {
      const since = this.index[this.index.length - 1]?.[0] ?? 0
      const st = await api(`/api/tuners/${this.id}?since=${since}&v=${this.viewer}`, { quiet: true })
      this.apply(st)
      if (st.status === 'error') { this.emit('fatal', st.error || 'The stream stopped.', st.errorCode); this.close() }
    } catch (e) {
      const err = e as { status?: number, code?: string, message?: string }
      if (err.status === 410) {
        // Stopped by an admin: don't reconnect, say who
        if (err.code === 'stopped') this.emit('stopped', err.message)
        // The device this one keeps in step with went elsewhere: what plays next comes from there
        else if (err.code === 'gave_way') this.emit('moved')
        // It failed (and why): show that; only a tuner that simply ended is worth reconnecting to
        else if (err.code && err.code !== 'tuner_gone') {
          this.emit('fatal', err.message || 'The stream stopped.', err.code)
        } else this.emit('gone')
        this.close()
      }
    }
  }

  private wake () { for (const w of this.waiters) w(); this.waiters.clear() }

  /** Up to `max` bytes at `offset`. Sequential reads share one streaming connection. */
  async read (offset: number, max: number): Promise<{ data: Uint8Array | null, start: number }> {
    if (offset < this.start) return { data: null, start: this.start }
    // Random reads of data we know is there (keyframe search): a one-off range request
    if ((!this.stream || this.stream.pos !== offset) && offset + max <= this.total - TS * 64) {
      const res = await fetch(`/api/tuners/${this.id}/range?offset=${offset}&length=${max}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (res.status === 410) throw new TunerGoneError('The stream ended.')
      // (what an error says is no video)
      if (!res.ok) throw new Error(`Stream request failed (HTTP ${res.status})`)
      const bufStart = Number(res.headers.get('x-buffer-start')) || 0
      const data = new Uint8Array(await res.arrayBuffer())
      if (!data.length && offset < bufStart) return { data: null, start: bufStart }
      return { data, start: bufStart }
    }
    if (!this.stream || this.stream.pos !== offset || this.stream.done) await this.openStream(offset)
    const s = this.stream!
    if (s.pos !== offset) return { data: null, start: s.pos }
    let chunk = s.pending
    s.pending = null
    if (!chunk) {
      const r = await s.reader.read().catch(() => ({ done: true, value: undefined }))
      if (r.done || !r.value) {
        s.done = true
        await this.upToDate()
        return { data: new Uint8Array(0), start: this.start }
      }
      chunk = r.value
    }
    if (chunk.length > max) { s.pending = chunk.subarray(max); chunk = chunk.subarray(0, max) }
    s.pos += chunk.length
    if (s.pos > this.total) { this.total = s.pos; this.lastDataAt = this.serverNow() }
    return { data: chunk, start: this.start }
  }

  /** A stream request that has been sent but not answered yet (close() cancels it) */
  private opening: AbortController | null = null

  private async openStream (offset: number) {
    this.stream?.ctrl.abort()
    this.opening?.abort()
    const ctrl = this.opening = new AbortController()
    let res: Response
    try {
      res = await fetch(`/api/tuners/${this.id}/stream?offset=${offset}&v=${this.viewer}`, {
        signal: ctrl.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      })
    } finally {
      if (this.opening === ctrl) this.opening = null
    }
    // Closed while the request was on its way: let go of the connection (the server counts it as a viewer)
    if (this.closed) { ctrl.abort(); throw new DOMException('aborted', 'AbortError') }
    if (res.status === 410) throw new TunerGoneError('The stream ended.')
    if (!res.ok || !res.body) throw new Error(`Stream request failed (HTTP ${res.status})`)
    const pos = Number(res.headers.get('x-start-offset') ?? offset)
    if (res.headers.get('x-fresh-start') === '1' && !this.discontinuities.includes(pos)) this.discontinuities.push(pos)
    this.stream = { pos, ctrl, reader: res.body.getReader(), pending: null, done: false }
  }

  /** Resolves once there are bytes at `offset` (it waits on the server's stream, never spins). */
  async waitForData (offset: number, signal: AbortSignal): Promise<void> {
    if (this.total > offset) return
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    if (!this.stream || this.stream.pos !== offset || this.stream.done) await this.openStream(offset)
    const s = this.stream!
    if (s.pos !== offset) { this.total = Math.max(this.total, s.pos); return }
    if (!s.pending) {
      const onAbort = () => s.ctrl.abort()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        const r = await s.reader.read().catch(() => ({ done: true as const, value: undefined }))
        if (r.done || !r.value) {
          s.done = true
          // The stream ended: what is inside changes here (the player has to know before it reads
          // on), or the tuner is closing, or the network is gone
          await this.upToDate()
          if (!this.discontinuities.includes(offset)) await new Promise((res) => setTimeout(res, 300))
          if (signal.aborted) throw new DOMException('aborted', 'AbortError')
          return
        }
        s.pending = r.value
        // The first of a channel only just opened. What is in it, and what time it is from, is asked before anybody
        // looks at it: a picture this browser can't show is converted, not tried.
        if (!this.timed) { await this.polling; if (!this.timed) await this.refresh() }
      } finally { signal.removeEventListener('abort', onAbort) }
    }
    this.total = Math.max(this.total, s.pos + s.pending!.length)
    this.lastDataAt = this.serverNow()
  }

  timeAt (offset: number) {
    const idx = this.index
    if (!idx.length) return this.serverNow()
    if (offset <= idx[0][1]) return idx[0][0] - (idx[0][1] - offset) / this.rate() * 1000
    let lo = 0, hi = idx.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (idx[mid][1] <= offset) lo = mid; else hi = mid - 1 }
    const a = idx[lo], b = idx[lo + 1]
    if (!b) return a[0] + (offset - a[1]) / this.rate() * 1000
    return a[0] + (b[0] - a[0]) * ((offset - a[1]) / Math.max(1, b[1] - a[1]))
  }

  /** Bytes per second: the server's estimate, else what the index shows */
  private rate () {
    if (this.bitrate > 1000) return this.bitrate
    const idx = this.index
    const a = idx[0], b = idx[idx.length - 1]
    return a && b && b[0] > a[0] ? Math.max(1000, ((b[1] - a[1]) / (b[0] - a[0])) * 1000) : 500_000
  }

  offsetAt (time: number) {
    const idx = this.index
    let off: number
    if (!idx.length) off = this.total
    else if (time <= idx[0][0]) off = idx[0][1]
    else if (time >= idx[idx.length - 1][0]) off = idx[idx.length - 1][1]
    else {
      let lo = 0, hi = idx.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (idx[mid][0] <= time) lo = mid; else hi = mid - 1 }
      const a = idx[lo], b = idx[lo + 1]
      off = a[1] + (b[1] - a[1]) * ((time - a[0]) / Math.max(1, b[0] - a[0]))
    }
    off = Math.max(this.start, Math.min(this.total, off))
    return off - (off % TS)
  }

  get startTime () { return this.startTimeAt || this.timeAt(this.start) }

  async close () {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.poll)
    this.opening?.abort()
    this.stream?.ctrl.abort()
    this.stream = null
    this.wake()
    fetch(`/api/tuners/${this.id}/viewers/${this.viewer}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined)
  }
}

/** A recording on the server, read by byte ranges. Seeking maps time to bytes linearly. */
export class RemoteFileSource extends EventEmitter implements ByteSource {
  readonly live = false
  start = 0
  total: number
  private timer: ReturnType<typeof setInterval> | null = null

  /** `growing`: it is still being made */
  constructor (readonly url: string, size: number, private durationMs: number, public growing: boolean) {
    super()
    this.total = size
    if (growing) this.timer = setInterval(() => { void this.refresh() }, 3000)
  }

  /** How big it is by now, how long, and whether that is all */
  private async refresh () {
    try {
      const res = await fetch(this.url, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      const n = Number(res.headers.get('content-length'))
      const long = Number(res.headers.get('x-duration')) * 1000
      if (n > this.total) {
        this.durationMs = long > 0 ? long : this.durationMs * (n / Math.max(1, this.total))
        this.total = n
      }
      if (res.headers.get('x-growing') !== '1') { this.growing = false; this.close() }
      this.emit('grow')
    } catch { /* the server is out of reach for a moment: what is known stays */ }
  }

  async read (offset: number, max: number) {
    const end = Math.min(this.total, offset + max) - 1
    if (end < offset) return { data: new Uint8Array(0), start: 0 }
    const res = await fetch(this.url, {
      headers: { range: `bytes=${offset}-${end}` },
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (res.status === 404 || res.status === 410) {
      this.emit('gone')
      throw new TunerGoneError('The recording is gone.')
    }
    if (!res.ok) throw new Error(`Recording read failed (HTTP ${res.status})`)
    return { data: new Uint8Array(await res.arrayBuffer()), start: 0 }
  }

  waitForData (_offset: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 1000)
      signal.addEventListener(
        'abort',
        () => { clearTimeout(t); reject(new DOMException('aborted', 'AbortError')) },
        { once: true }
      )
    })
  }

  timeAt (offset: number) { return this.total ? (offset / this.total) * this.durationMs : 0 }
  offsetAt (time: number) {
    const off = Math.floor(Math.max(0, Math.min(1, time / Math.max(1, this.durationMs))) * this.total)
    return off - (off % TS)
  }

  close () { if (this.timer) clearInterval(this.timer); this.timer = null }
}

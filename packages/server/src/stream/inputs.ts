// Where a tuner's data comes from: the provider's MPEG-TS over http, anything else through ffmpeg, or another
// tuner's buffer converted to a lower quality.

import { PROVIDER, UpstreamError, upstream } from '../net/fetch'
import { REST_MS, isLimitStatus, limitBackoff } from '../net/limiter'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import { spawnFfmpeg, lastError, brokeOff, kill, type FfProc } from './ffmpeg'
import { videoEncodeArgs, convertOtherwise, chipFailed, audioAacArgs, CHANNEL_IN } from './encode'
import { findRandomAccess } from '@broadcastr/core/lib/keyframe'
import { TS, findSync } from './ts'
import { canWrite } from '../http/router'
import { untilRoom } from './room'
import type { Tuner } from './tuner'

export interface InputHandlers {
  data: (chunk: Uint8Array) => void
  /**
   * A new connection began (timestamps may jump from here). `fresh`: what comes next has a clock of its own and
   * nothing in it was sent before, as from an ffmpeg of ours; a provider may repeat itself.
   */
  connected: (fresh?: boolean) => void
  /** The provider says all its streams are in use, and is being asked again (or no longer) */
  waiting: (full: boolean) => void
  reconnecting: (attempt: number, why?: string) => void
  fatal: (message: string, code?: string) => void
}

export interface Input {
  start: (h: InputHandlers) => void
  stop: () => void
  /** Video is converted with something else from now on (another graphics chip, say): carries on with that */
  convertAnew?: () => void
  /** Shown on the dashboard */
  readonly describe: string
}

/**
 * A provider that says all its streams are in use is asked again for this long (ms). Some go on counting a stream
 * for two or three minutes after it has ended, above all one from their archive.
 */
const FULL_PATIENCE = 300_000
/** What the provider says it counts, and what it has been asked, for every channel on a login (net/limiter.ts) */
export interface Room {
  /** Refused, as all its streams are in use */
  refused: (status: number) => void
  /** How long until it may be asked again (ms). `picked`: the channel was only just chosen */
  askIn: (picked: boolean) => number
  /** It gave the channel */
  came: () => void
  /** Does it say itself that a stream is free by now? Undefined: it doesn't say */
  free: () => Promise<boolean | undefined>
}
/** An answer with no MPEG-TS in this much of it (bytes) is something else */
const LOOKED = 512 * 1024
/** Nothing has come for this long, though it was asked for again and again: it is the channel, not the last one */
const NOTHING_CAME = 20_000
/** ffmpeg that sends nothing for this long (ms) is stuck: the provider's list stands still, or it never noticed */
const SILENT = 30_000

/** Plain HTTP MPEG-TS (Xtream live .ts and most M3U channels). Reconnects on drops. */
export class HttpTsInput implements Input {
  private ctrl = new AbortController()
  private stopped = false
  /** Takes over when the address turns out to be a playlist */
  private other: Input | undefined
  get describe () { return this.other?.describe ?? 'HTTP MPEG-TS' }
  /** `othersOnSource`: how many other streams broadcastr has open on this source right now
   *  (-1: it just closed an idle one to make room, so try again in a moment).
   *  `justClosed`: did a connection of ours to this source close moments ago? (The provider may
   *  still be counting it, and answer with whatever error it likes.)
   *  `playlist`: reads the same address when it is a playlist, whatever it looked like. */
  constructor (
    private url: string,
    private othersOnSource: () => number = () => 0,
    private justClosed: (learn?: boolean) => boolean = () => false,
    private playlist?: () => Input,
    private room?: Room,
    private publicOnly = false
  ) {}

  /** `free` was believed once, and the provider refused all the same: what it says there is no use */
  private misled = false

  start (h: InputHandlers) { void this.loop(h) }

  private async loop (h: InputHandlers) {
    let retries = 0
    let limited = 0
    let limitedSince = 0
    let refused = 0
    /** The last go got no answer at all: that is the network, or the provider's server, not the channel */
    let away = false
    /** What has come, in bytes, of what is a channel */
    let total = 0
    /** The longest pause it has made, and when it was last hung up on for one longer than that */
    let pause = 0
    let hungUp = 0
    // Asked once per channel start
    let soon: boolean | undefined
    const justClosed = () => (soon ??= this.justClosed())
    // The provider was still counting the last connection: it gets longer after a close from now on (told once)
    let learned = false
    const learn = () => { if (justClosed() && !learned) { learned = true; this.justClosed(true) } }
    const asked = Date.now()
    // Asked often enough for something that never came. (Some providers hang up, or send nothing, as long as they
    // count a connection that has just closed. The player waits half a minute, and should hear why before that.)
    const enough = () => total === 0 && retries >= 3 && (!justClosed() || Date.now() - asked > NOTHING_CAME)
    let picked = true
    while (!this.stopped) {
      const wait = this.room?.askIn(picked) ?? 0
      picked = false
      if (wait > 0) {
        if (wait > 3000) h.waiting(true)
        if (await untilRoom(wait, () => this.stopped, this.misled ? undefined : this.room?.free)) this.misled = true
        if (this.stopped) return
      }
      try {
        const { publicOnly } = this
        const res = await upstream(this.url, {
          signal: this.ctrl.signal, timeout: 15_000, who: PROVIDER, publicOnly,
        })
        away = false
        if (!res.ok) {
          res.body?.cancel().catch(() => undefined)
          throw Object.assign(new Error(`Stream returned HTTP ${res.status}`), { status: res.status })
        }
        if (!res.body) throw new Error('Empty response')
        h.connected()
        const reader = res.body.getReader()
        let got = false
        /** What came before it was clear that this is a channel */
        let head: Uint8Array = new Uint8Array(0)
        // A connection that has gone quiet counts as dropped. How long is quiet depends on the provider:
        // most send all the time, some a few seconds' worth at once every few seconds. Three times the
        // longest pause it has made so far, then, but no less than 6 and no more than 20 seconds.
        // (Hung up on twice within a minute, it wasn't dropped: it sends more at once, less often.)
        const began = Date.now()
        let here = 0
        let lastData = began
        const quiet = () => got && total > 1_000_000 ? Math.min(20_000, Math.max(6000, pause * 3)) : 20_000
        const watchdog = setInterval(() => {
          const silent = Date.now() - lastData
          if (silent <= quiet()) return
          if (Date.now() - hungUp < 60_000) pause = Math.max(pause, silent)
          hungUp = Date.now()
          reader.cancel().catch(() => undefined)
        }, 1000)
        try {
          while (!this.stopped) {
            const { done, value } = await reader.read()
            if (done) break
            const now = Date.now()
            if (got) pause = Math.max(pause, now - lastData)
            lastData = now
            let data: Uint8Array = value
            if (!got) {
              // An error page or a message is no channel, though it came with a 200: it mustn't count as a
              // connection that works, or it would be asked for again at once, for ever
              data = head = joined(head, value)
              if (findSync(head) < 0) {
                if (head.length > LOOKED) break
                continue
              }
              got = true
              limited = limitedSince = 0
              this.room?.came()
              this.misled = false
              // (a "not found" that was over a moment later meant the same)
              if (refused) learn()
              refused = 0
              h.waiting(false)
            }
            total += data.length
            here += data.length
            // (a few pictures and gone again, over and over, is one that drops: asked for less and less often)
            if (retries && (here > 1_000_000 || now - began > 5000)) retries = 0
            h.data(data)
          }
          if (!got && !this.stopped && this.playlist && /^\s*#EXTM3U/.test(text(head))) {
            this.other = this.playlist()
            this.other.start(h)
            return
          }
        } finally {
          clearInterval(watchdog)
          // Always let go of the connection (the provider counts it until it's closed)
          reader.cancel().catch(() => undefined)
        }
        if (this.stopped) return
      } catch (e) {
        if (this.stopped || (e as Error).name === 'AbortError') return
        away = e instanceof UpstreamError
        const status = (e as { status?: number }).status
        if (isLimitStatus(status)) {
          learn()
          const others = this.othersOnSource()
          // An idle channel on this provider was just closed to make room: retry as soon as the provider notices
          if (others < 0 && total === 0) {
            h.reconnecting(1, `HTTP ${status}`)
            await sleep(1500)
            continue
          }
          limited++
          limitedSince ||= Date.now()
          this.room?.refused(status!)
          // Refused while we already have streams open there: that's the account's limit, no point retrying for long
          if (limited >= 2 && total === 0 && others > 0) { h.fatal(`HTTP ${status}`, 'connection_limit'); return }
          if (Date.now() - limitedSince > FULL_PATIENCE) {
            h.fatal(
              `Your provider goes on saying that all its streams are in use (HTTP ${status}). Stop what is playing or recording in other apps, or try again in a few minutes.`,
              'provider_full'
            )
            return
          }
          // (said from the second refusal on: the first is often over before anybody has read it)
          if (limited > 1) h.waiting(true)
          h.reconnecting(limited, `HTTP ${status}`)
          if (!this.room) await sleep(limitBackoff(limited))
          continue
        }
        if (status && [401, 403, 404, 405, 406, 410, 451].includes(status) && total === 0) {
          // Providers don't all say "too many connections" the same way: plenty answer 403 or 404 while
          // they still count a connection that closed a moment ago (a channel change, a movie, another
          // device). So a refusal gets another go before it's reported: a few when something of ours
          // did just close or is still open there, one otherwise (a dead channel stays quick to fail).
          const likelyBusy = justClosed() || this.othersOnSource() !== 0
          refused++
          if (refused <= (likelyBusy ? 3 : 1)) {
            h.reconnecting(refused, `HTTP ${status}`)
            await sleep(1500 * refused)
            continue
          }
          h.fatal(
            status === 403 || status === 401
              ? `Stream refused (HTTP ${status}). The account may be at its connection limit, or expired.`
              : `Stream not available (HTTP ${status}).`
          )
          return
        }
        if (enough()) {
          h.fatal((e as Error).message || 'Could not connect to the stream.', away ? 'unreachable' : undefined)
          return
        }
      }
      if (enough()) {
        h.fatal('Your provider answered, but sent no video for this channel. It may be offline.')
        return
      }
      retries++
      if (retries > 12) {
        if (away) h.fatal("Couldn't reach your provider.", 'unreachable')
        else h.fatal('The stream keeps dropping. Gave up after 12 reconnects.')
        return
      }
      h.reconnecting(retries)
      // One that was playing is asked again as soon as a provider may be (see REST_MS): viewers have a few
      // seconds in hand, no more
      const longer = 500 * 2 ** Math.min(retries, 4)
      await sleep(retries === 1 && total > 0 ? REST_MS : Math.min(total > 0 ? 8000 : 4000, longer))
    }
  }

  stop () { this.stopped = true; this.ctrl.abort(); this.other?.stop() }
}

const joined = (a: Uint8Array, b: Uint8Array) => {
  if (!a.length) return b
  const both = new Uint8Array(a.length + b.length)
  both.set(a)
  both.set(b, a.length)
  return both
}
/** How it begins, in letters */
const text = (b: Uint8Array) => Buffer.from(b.subarray(0, 64)).toString('latin1').replace(/^\xef\xbb\xbf/, '')

/** Anything ffmpeg can read (HLS, RTMP, RTSP, UDP…), remuxed to MPEG-TS without re-encoding. */
export class FfmpegInput implements Input {
  private proc: FfProc | null = null
  private stopped = false
  readonly describe: string
  /** `playlist`: it is one for certain, though its address doesn't look it (ffmpeg wouldn't believe that) */
  constructor (
    private url: string,
    private userAgent: string,
    private label: string,
    private playlist = false
  ) {
    this.describe = 'ffmpeg (' + (playlist || /\.m3u8/i.test(url) ? 'HLS' : url.split(':')[0].toUpperCase()) + ')'
  }

  start (h: InputHandlers) {
    let retries = 0
    const run = () => {
      if (this.stopped) return
      const http = /^https?:/i.test(this.url)
      const args = [
        ...(http
          ? [
            '-user_agent',
            this.userAgent,
            '-reconnect',
            '1',
            '-reconnect_streamed',
            '1',
            '-reconnect_on_network_error',
            '1',
            '-reconnect_delay_max',
            '5',
            '-rw_timeout',
            '20000000',
          ]
          : []),
        ...(this.playlist ? ['-f', 'hls'] : []),
        '-fflags', '+genpts+discardcorrupt', '-i', this.url,
        '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-f', 'mpegts', '-mpegts_flags', '+resend_headers', 'pipe:1',
      ]
      let p: FfProc
      try {
        p = spawnFfmpeg(args, { label: this.label, kind: 'remux' })
      } catch (e) {
        h.fatal((e as Error).message)
        return
      }
      this.proc = p
      let got = false
      let lastData = Date.now()
      const watchdog = setInterval(() => { if (Date.now() - lastData > SILENT) kill(p) }, 2000)
      p.stdout.on('data', (d: Buffer) => {
        lastData = Date.now()
        if (!got) {
          got = true
          retries = 0
          h.connected(true)
        }
        h.data(d)
      })
      p.on('exit', () => {
        clearInterval(watchdog)
        if (this.stopped) return
        retries++
        if (!got && retries > 3) {
          h.fatal(lastError(p).trim().split('\n').pop() || 'The stream could not be opened.')
          return
        }
        if (retries > 12) { h.fatal('The stream keeps dropping. Gave up after 12 reconnects.'); return }
        h.reconnecting(retries)
        setTimeout(run, Math.min(8000, 700 * 2 ** Math.min(retries, 4))).unref?.()
      })
    }
    run()
  }

  stop () { this.stopped = true; kill(this.proc) }
}

/** A channel that shows no keyframe for this long doesn't mark them (ms) */
const NO_KEYFRAME = 12_000

/** A lower-quality copy of another tuner (transcoded), sharing its provider connection. */
export class DerivedInput implements Input {
  private proc: FfProc | null = null
  private stopped = false
  private ctrl = new AbortController()
  /** Since when this is to carry on with other settings (0: it isn't) */
  private anew = 0
  private tell = () => undefined as void
  readonly describe: string
  constructor (
    private parent: Tuner,
    private profile: string,
    private settings: () => ServerSettings,
    private label: string,
    private log: (text: string) => void,
    /** ffmpeg runs: from here on it is counted among those that do */
    private running: () => void = () => undefined
  ) {
    this.describe = `transcode ${profile} of ${parent.id}`
  }

  start (h: InputHandlers) {
    const lease = 'derived:' + this.profile
    this.parent.streamOpened(lease, { userName: 'transcode ' + this.profile })
    // (whoever waits for this waits for the channel it is made from)
    this.tell = () => h.waiting(this.parent.waiting)
    this.parent.on('status', this.tell)
    this.tell()
    const id = 'live:' + this.parent.channel.id
    const inside = () => this.parent.mediaSummary().videoCodec
    const run = async () => {
      // A channel only just opened says what is in it with its first data, and whether its picture comes
      // as fields with its first keyframe: the graphics chip has to know both
      const wait = this.settings().hwaccel === 'none' ? 0 : 60
      const said = () => inside() && (inside() !== 'h264' || this.parent.fields() !== undefined)
      for (let i = 0; i < wait && !said() && !this.stopped; i++) await sleep(50)
      let offset = this.parent.liveOffset(500)
      /** This ffmpeg takes over from the last one on a keyframe: to everybody else nothing happened */
      let takesOver = false
      while (!this.stopped) {
        const from = offset
        this.anew = 0
        const codec = inside()
        // (a picture that comes as fields, interlaced, is made whole on the way, and not by the graphics chip)
        const video = codec ? { codec, interlaced: this.parent.fields() ?? undefined } : undefined
        const enc = videoEncodeArgs(this.settings(), this.profile, { live: true, id, video })
        const prof = this.profile
        const args = [
          ...enc.pre,
          ...CHANNEL_IN,
          '-map',
          '0:v:0?',
          '-map',
          '0:a:0?',
          ...enc.args,
          ...audioAacArgs(prof === '480p' || prof === '360p' ? '128k' : '160k'),
          '-f',
          'mpegts',
          'pipe:1',
        ]
        let p: FfProc
        try {
          p = spawnFfmpeg(args, { label: this.label, kind: 'transcode' }, true)
        } catch (e) {
          h.fatal((e as Error).message)
          return
        }
        this.proc = p
        this.running()
        let got = false
        p.stdout.on('data', (d: Buffer) => {
          if (!got) {
            got = true
            // (its clock starts over, but nothing is missing or sent twice, as after a lost connection)
            if (!takesOver) h.connected(true)
            takesOver = false
          }
          h.data(d)
        })
        p.stdin!.on('error', () => undefined)
        const over = new AbortController()
        const exited = new Promise<void>((r) => p.on('exit', () => { over.abort(); r() }))
        let done = false
        // Feed the parent's bytes in; stop at a discontinuity (restart ffmpeg there)
        try {
          for await (const chunk of this.parent.readFrom(offset, this.ctrl.signal, { stopAtDiscontinuity: true })) {
            const end = this.anew ? this.handOver(chunk) : -1
            const part = end < 0 ? chunk : chunk.subarray(0, end)
            offset += part.length
            if (!p.stdin!.write(part)) await canWrite(p.stdin!, over.signal)
            // (stopped while it waited: the lease that was just given back is not taken again, which kept a
            // channel nobody watched open for another minute)
            if (this.stopped || p.exitCode !== null || p.signalCode !== null) break
            if (end >= 0) { done = true; break }
            this.parent.addViewer(lease, { streaming: true })
          }
        } catch (e) {
          if ((e as { behind?: number }).behind !== undefined) {
            offset = this.parent.liveOffset(500)
            takesOver = false
          }
        }
        if (done) {
          // It finishes what it was given, and the next one goes on from there
          p.stdin!.end()
          await Promise.race([exited, sleep(3000)])
          kill(p)
          await exited
          if (this.stopped) return
          takesOver = true
          continue
        }
        // It stopped by itself, with an error: the next one does it another way, if there is one
        const running = p.exitCode === null && p.signalCode === null
        const broke = brokeOff(p) && convertOtherwise(id, enc)
        if (broke) this.log(`${this.label}: ${chipFailed(enc)}`)
        kill(p)
        await exited
        if (this.stopped) return
        // The channel itself has ended: what it died of, not that there was nothing to convert
        if (this.parent.closed && this.parent.error) { h.fatal(this.parent.error, this.parent.errorCode); return }
        // (what is inside changed again before anything had come of it: nothing failed, it goes on from there)
        if (!got && running && !this.parent.closed && this.parent.discontinuities.includes(offset)) {
          takesOver = false
          continue
        }
        if (!got && !broke) {
          h.fatal('Transcoding failed: ' + (lastError(p).trim().split('\n').pop() || 'ffmpeg stopped'))
          return
        }
        if (!got) { offset = takesOver ? from : this.parent.liveOffset(500); continue }
        const d = this.parent.nextDiscontinuity(offset - 1)
        if (d !== undefined) offset = d
        h.reconnecting(1)
      }
    }
    void run()
  }

  convertAnew () { this.anew = Date.now() }

  /** Where in this piece the next ffmpeg can take over: at a keyframe, or anywhere if none comes. -1: not here. */
  private handOver (chunk: Buffer) {
    const key = findRandomAccess(chunk, Infinity)
    return key >= 0 ? key * TS : Date.now() - this.anew > NO_KEYFRAME ? 0 : -1
  }

  stop () {
    this.stopped = true
    this.ctrl.abort()
    kill(this.proc)
    this.parent.off('status', this.tell)
    this.parent.removeViewer('derived:' + this.profile)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

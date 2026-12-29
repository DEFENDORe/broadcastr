// HLS for players that can't use Media Source Extensions (iPhone Safari, and the iPhone home-screen
// app). ffmpeg writes short segments to a temporary folder; Safari plays the playlist natively, which
// also gives it AirPlay, picture in picture and background audio.
//
//   live channel  → the shared tuner's bytes piped into ffmpeg (video copied, sound to AAC); a rolling
//                   playlist with ~10 minutes to rewind through
//   file          → movie, episode, recording or catch-up from a start time (copied or converted);
//                   an EVENT playlist that grows as ffmpeg goes, so the player can seek back
//
// A session ends when the next one replaces it, when the player says it is done, or when it has not asked for
// anything in a while. A paused film asks for nothing either, so that takes longer, unless somebody else needs
// the provider's stream (endQuiet). Once ffmpeg has read all of a film, it holds on to nothing but the disk.

import { STREAM_EPOCH } from '@broadcastr/core/together'
import { mkdirSync, rmSync, existsSync, readFileSync, createReadStream, statSync } from 'node:fs'
import { rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { App } from '../app'
import { HttpError, pipeFile, type Ctx } from '../http/router'
import { diskSays } from '../disk'
import { passed } from '../net/passed'
import { superseded } from './players'
import { kill, lastError, brokeOff, refused, ff, type FfProc } from './ffmpeg'

export interface HlsSession {
  id: string
  key: string
  dir: string
  userId: string
  live: boolean
  started: number
  lastSeen: number
  proc: FfProc | null
  error?: string
  done: boolean
  /** Ended because its player asked for something else */
  replaced?: boolean
  /** Requests for the playlist so far, and whether one was answered */
  asking: number
  told?: boolean
  /** The provider is full, and is being waited for */
  waiting?: boolean
  stop: () => void
  /** There is something to play */
  began?: () => void
  /** What it died of, when what it was made from knows better than ffmpeg */
  why?: () => string | undefined
  /** Live: the longest segment length the player has been told (it must not change mid-stream) */
  targetDuration?: number
  /**
   * Live: the stream's own time (ms) of the first picture ffmpeg was given, if that could be read; and the date
   * ffmpeg put on its first segment. With the two, every segment is dated by the stream's clock (watching together).
   */
  clock?: () => number | undefined
  firstDate?: number
}

/** How long a player may ask for nothing. Live: it asks every couple of seconds, or has gone */
const IDLE_LIVE_MS = 15_000
/** A film that is still being read, from a provider maybe; and one that is here as a whole, for a longer pause */
const IDLE_MS = 5 * 60_000
const IDLE_WHOLE_MS = 30 * 60_000
/** Looked at every ten seconds. If that long ago, the computer was asleep, or stood still */
const ASLEEP = 30_000
/** A film that nobody has asked anything of for this long gives way to whoever needs its connection */
const QUIET_FILM_MS = 40_000

/**
 * A copied film is on the disk within minutes, and some are bigger than the disk. With less than this left (bytes)
 * it ends where it is: the player shows that much, then asks for the rest, which takes the place of this.
 */
const ROOM = 1e9

/** The player a session belongs to: one thing at a time each */
export const laneOf = (key: string) => key.split('|lane=')[1]

/** A session on its way, and how many requests wait for it */
interface Coming { key: string, ctrl: AbortController, asking: number, session: Promise<HlsSession> }

export class HlsSessions {
  private byId = new Map<string, HlsSession>()
  private byKey = new Map<string, HlsSession>()
  private coming = new Map<string, Coming>()
  private root: string
  private sweeping: ReturnType<typeof setInterval>
  private watching: ReturnType<typeof setInterval>

  constructor (private app: App) {
    this.root = join(app.paths.tmp, 'hls')
    try { rmSync(this.root, { recursive: true, force: true }) } catch { /* left from last time */ }
    mkdirSync(this.root, { recursive: true })
    this.sweeping = setInterval(() => this.sweep(), 10_000)
    this.sweeping.unref?.()
    this.watching = setInterval(() => { void this.watchDisk() }, 1000)
    this.watching.unref?.()
  }

  private async watchDisk () {
    const writing = [...this.byId.values()].filter((s) => !s.live && s.proc && !isWhole(s) && !s.error)
    if (!writing.length) return
    const disk = await statfs(this.root).catch(() => undefined)
    if (!disk || disk.bavail * disk.bsize > ROOM) return
    // (what was played before this is still being cleared away)
    for (const s of writing) {
      if (passed() - s.started < 10_000) continue
      s.error = "The server's disk is full."
      this.app.log('warn', `${s.error} A film for an iPhone was stopped for that, and goes on from there.`)
      kill(s.proc)
    }
  }

  /**
   * The session for `key`, made by `make` if there is none: that may take a while, as the provider's stream has
   * to be free. So what this player had before ends first, and what it still waits for is given up. Two requests
   * for the same thing (Safari likes to ask twice) wait for the same one. `gone`: this request was closed.
   */
  async take (key: string, gone: AbortSignal, make: (signal: AbortSignal) => Promise<HlsSession>): Promise<HlsSession> {
    const have = this.find(key)
    if (have) return have
    const lane = laneOf(key)
    let coming = this.coming.get(lane)
    // (one given up may take a moment to end: whoever asks again isn't to share its fate)
    if (coming?.key !== key || coming.ctrl.signal.aborted) {
      coming?.ctrl.abort()
      this.endOthers(key)
      const ctrl = new AbortController()
      const made: Coming = { key, ctrl, asking: 0, session: make(ctrl.signal) }
      const done = () => { if (this.coming.get(lane) === made) this.coming.delete(lane) }
      made.session.then(done, done)
      this.coming.set(lane, coming = made)
    }
    const mine = coming
    mine.asking++
    const leave = () => {
      if (--mine.asking > 0) return
      if (this.coming.get(lane) === mine) this.coming.delete(lane)
      mine.ctrl.abort()
    }
    if (gone.aborted) leave(); else gone.addEventListener('abort', leave, { once: true })
    try {
      return await mine.session
    } catch (e) {
      if (mine.ctrl.signal.aborted) throw superseded()
      throw e
    } finally { gone.removeEventListener('abort', leave) }
  }

  /** One stream per player: a new start time replaces the old one */
  private endOthers (key: string) {
    const lane = laneOf(key)
    if (!lane) return
    for (const s of [...this.byId.values()]) {
      if (s.key === key || laneOf(s.key) !== lane) continue
      s.replaced = true
      this.end(s)
    }
  }

  /**
   * The session for `key` (same content, same options, same player), started if needed.
   * `start` launches ffmpeg writing `index.m3u8` and segments into `dir`, and returns what to do on stop.
   */
  open (
    key: string,
    userId: string,
    live: boolean,
    start: (dir: string, s: HlsSession) => {
      proc: FfProc
      stop?: () => void
      why?: () => string | undefined
      respawn?: () => FfProc
      /** The provider has been asked often enough, and is full */
      full?: () => boolean
      /** Refused: waits until the provider may be asked again, however long. False: no more of that. Undefined: not
       *  for being full */
      again?: (err: string) => Promise<boolean> | undefined
      /** ffmpeg is through, and won't be started again: what it read from isn't needed any more */
      through?: () => void
      /** Nothing came of it: will starting it again do it another way? */
      otherwise?: () => boolean
      began?: () => void
      clock?: () => number | undefined
    }
  ): HlsSession {
    const have = this.byKey.get(key)
    if (have && !have.done) { have.lastSeen = passed(); return have }
    this.endOthers(key)
    const id = randomBytes(9).toString('base64url')
    const dir = join(this.root, id)
    try { mkdirSync(dir, { recursive: true }) } catch (e) {
      throw new HttpError(507, `${diskSays(e) ?? "The server couldn't make a folder for this."} It can't be played now.`)
    }
    const s: HlsSession = {
      id,
      key,
      dir,
      userId,
      live,
      started: passed(),
      lastSeen: passed(),
      proc: null,
      done: false,
      asking: 0,
      stop: () => undefined,
    }
    this.byId.set(id, s)
    this.byKey.set(key, s)
    try {
      const r = start(dir, s)
      s.stop = r.stop ?? (() => undefined)
      s.why = r.why
      s.clock = r.clock
      s.began = r.began
      let attempt = 0
      const watch = (proc: FfProc) => {
        s.proc = proc
        proc.on('exit', (code) => {
          if (s.done) return
          const err = lastError(proc)
          const nothing = !s.error && brokeOff(proc) && !existsSync(join(dir, 'index.m3u8'))
          if (nothing && r.respawn && !refused(err) && !/No such file/i.test(err) && r.otherwise?.()) {
            try { watch(r.respawn()) } catch (e) { s.error = (e as Error).message; r.through?.() }
            return
          }
          const waits = nothing && r.respawn ? r.again?.(err) : undefined
          if (waits) {
            s.waiting = true
            void waits.catch(() => false).then((on) => {
              s.waiting = false
              if (s.done) return
              if (!on) { s.error = r.why?.() ?? "Your provider's streams are all in use."; r.through?.(); return }
              try { watch(r.respawn!()) } catch (e) { s.error = (e as Error).message; r.through?.() }
            })
            return
          }
          // Refused by the provider before anything was written: wait and try again
          if (nothing && r.respawn && attempt < 4 && refused(err) && !r.full?.()) {
            const wait = 1500 * ++attempt
            this.app.log('warn', `provider refused the connection, retrying in ${wait / 1000}s (${attempt})`)
            setTimeout(() => {
              if (s.done) return
              try { watch(r.respawn!()) } catch (e) { s.error = (e as Error).message; r.through?.() }
            }, wait).unref?.()
            return
          }
          if (code && code !== 255) s.error ??= err.trim().split('\n').pop() || `ffmpeg stopped (${code})`
          r.through?.()
          // A finished file stays readable until the player lets go of it
          if (s.live) this.end(s)
        })
      }
      watch(r.proc)
    } catch (e) {
      this.end(s)
      throw e
    }
    return s
  }

  /** The rest of a film can't be had. What there is of it can be watched (see servePlaylist). */
  breakOff (s: HlsSession, why: string) {
    s.error = why
    kill(s.proc)
  }

  end (s: HlsSession) {
    if (s.done && !this.byId.has(s.id)) return
    s.done = true
    kill(s.proc)
    try { s.stop() } catch { /* ignore */ }
    this.byId.delete(s.id)
    if (this.byKey.get(s.key) === s) this.byKey.delete(s.key)
    // (not while everything else waits: a film is some thousands of segments, which took half a second to remove
    // on a fast disk, and channels are written to their buffers by the same thread)
    setTimeout(() => { void rm(s.dir, { recursive: true, force: true }).catch(() => undefined) }, 5000).unref?.()
  }

  /** The server stops: nothing is left of any of it. (An ffmpeg that was told to stop, or not even that, went on
   *  converting a film to its end, for nobody: it writes to files, so it never notices that the server has gone.) */
  close () {
    clearInterval(this.sweeping)
    clearInterval(this.watching)
    for (const c of this.coming.values()) c.ctrl.abort()
    for (const s of [...this.byId.values()]) {
      try { s.proc?.kill('SIGKILL') } catch { /* it has ended */ }
      this.end(s)
    }
    try { rmSync(this.root, { recursive: true, force: true }) } catch { /* the next start removes it */ }
  }

  private swept = passed()
  private sweep () {
    const now = passed()
    // (nobody could ask for anything while the computer slept: they are given their time again from here)
    if (now - this.swept > ASLEEP) for (const s of this.byId.values()) s.lastSeen = now
    this.swept = now
    const patience = (s: HlsSession) =>
      s.live ? IDLE_LIVE_MS : s.error ? QUIET_FILM_MS : isWhole(s) ? IDLE_WHOLE_MS : IDLE_MS
    for (const s of [...this.byId.values()]) if (now - s.lastSeen > patience(s)) this.end(s)
  }

  /**
   * The playlist, once ffmpeg has written its first segments; segment links get the stream token.
   * Always the one with the segments, also for HDR. Apple's rules want HDR declared first in a
   * playlist above it (VIDEO-RANGE=PQ), but an iPhone given that never even fetched the stream, and
   * without VIDEO-RANGE it stopped at the first segment; handed this one, it plays HDR at once.
   */
  async servePlaylist (
    ctx: Ctx, s: HlsSession, token: string,
    link = (id: string, file: string) => `/api/hls/${id}/${file}?st=${encodeURIComponent(token)}`
  ) {
    s.lastSeen = passed()
    const file = join(s.dir, 'index.m3u8')
    let deadline = passed() + 30_000
    // Wait for a couple of segments so playback doesn't stall straight away
    s.asking++
    for (;;) {
      if (ctx.res.destroyed) {
        // A film nobody has seen anything of yet, and the only one who asked for it has gone: the provider's
        // stream isn't kept for that
        if (!s.live && !s.told && --s.asking === 0) this.end(s)
        return
      }
      if (s.replaced) throw superseded()
      // (it is being waited for, however long that takes)
      s.lastSeen = passed()
      if (s.waiting) deadline = passed() + 30_000
      if (existsSync(file)) {
        const text = readFileSync(file, 'utf8')
        const segs = (text.match(/^#EXTINF/gm) ?? []).length
        // Live wants three (about 6 seconds in hand, so a slow moment on the network doesn't show);
        // a channel that has only just been tuned gets going with two rather than keep you waiting
        const seconds = [...text.matchAll(/^#EXTINF:([\d.]+)/gm)].reduce((n, m) => n + Number(m[1]), 0)
        const want = s.live && passed() - s.started < 2500 && seconds < 6 ? 3 : 2
        if (segs >= want || /#EXT-X-ENDLIST/.test(text) || (s.done && segs)) break
      }
      if (s.error || s.done) {
        // (or whoever asks for the same again would be told the same, whatever has changed meanwhile)
        this.end(s)
        throw new HttpError(502, s.why?.() ?? s.error ?? 'This stream has ended.')
      }
      if (passed() > deadline) throw new HttpError(504, "The stream didn't start in time.")
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!s.told) s.began?.()
    s.told = true
    let text = readFileSync(file, 'utf8')
    // ffmpeg gave up in the middle of it. Told that this is the end, the player plays what there is and then asks
    // for the rest; without that it would wait for more for ever.
    if (s.error && !s.live && !/#EXT-X-ENDLIST/.test(text)) text = text.trimEnd() + '\n#EXT-X-ENDLIST\n'
    let lines = text.split('\n')
    // A file: from the beginning. A playlist that is still growing is otherwise played from near
    // its newest segment, and ffmpeg copying a picture is minutes ahead within seconds
    if (!s.live) lines.splice(1, 0, '#EXT-X-START:TIME-OFFSET=0,PRECISE=YES')
    // Live: no start point is given, so Safari picks its own (about three segments back from the end),
    // which is what keeps it smooth. The segment length it is told must never change while it plays:
    // ffmpeg raises it when a longer segment turns up, so hold on to the longest seen.
    if (s.live) {
      const i = lines.findIndex((l) => l.startsWith('#EXT-X-TARGETDURATION:'))
      if (i >= 0) {
        s.targetDuration = Math.max(s.targetDuration ?? 0, Number(lines[i].split(':')[1]) || 0)
        lines[i] = '#EXT-X-TARGETDURATION:' + s.targetDuration
      }
      // ffmpeg dates each segment, from the moment it began: the same dates counted by the stream's own clock
      // tell a phone which frame it shows (core/src/together.ts). Where that clock isn't known they are left out.
      const from = s.clock?.()
      const DATE = '#EXT-X-PROGRAM-DATE-TIME:'
      const whole = /^#EXT-X-MEDIA-SEQUENCE:0\s*$/m.test(text)
      lines = lines.flatMap((line) => {
        if (!line.startsWith(DATE)) return [line]
        const at = Date.parse(line.slice(DATE.length).trim())
        if (!Number.isFinite(at)) return []
        if (whole) s.firstDate ??= at
        if (from === undefined || s.firstDate === undefined) return []
        return [DATE + new Date(STREAM_EPOCH + from + at - s.firstDate).toISOString()]
      })
    }
    const out = lines.map((line) => {
      if (line && !line.startsWith('#')) return link(s.id, line.trim())
      // fMP4 init segment
      return line.replace(/URI="([^"]+)"/, (_m, f: string) => `URI="${link(s.id, f)}"`)
    }).join('\n')
    ctx.res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' })
    ctx.res.end(out)
  }

  /** A segment (or the fMP4 init segment) */
  serveSegment (ctx: Ctx, id: string, name: string, userId: string) {
    const s = this.byId.get(id)
    if (!s || s.userId !== userId) throw new HttpError(404, 'This stream has ended.')
    if (!/^[\w.-]+\.(ts|m4s|mp4)$/.test(name)) throw new HttpError(404, 'No such segment')
    s.lastSeen = passed()
    const file = join(s.dir, name)
    if (!existsSync(file)) throw new HttpError(404, 'Segment gone')
    const size = statSync(file).size
    ctx.res.writeHead(200, {
      'content-type': name.endsWith('.ts') ? 'video/mp2t' : 'video/mp4',
      'content-length': String(size),
      'cache-control': 'no-store',
    })
    pipeFile(createReadStream(file), ctx.res)
  }

  get (id: string) { return this.byId.get(id) }

  /** A player stopped (or is going away): end what it was streaming */
  endLane (userId: string, lane: string) {
    let n = 0
    this.coming.get(`${userId}:${lane}`)?.ctrl.abort()
    for (const s of [...this.byId.values()]) {
      if (s.userId === userId && laneOf(s.key) === `${userId}:${lane}`) { this.end(s); n++ }
    }
    return n
  }

  /**
   * The provider is full: let go of streams whose player has gone quiet (closed without saying so, or a long
   * pause). `except`: the channel it is needed for.
   */
  endQuiet (ms = 6000, except?: string) {
    let n = 0
    const now = passed()
    for (const s of [...this.byId.values()]) {
      if (except && s.key.startsWith(`live:${except}:`)) continue
      // (a phone asks about once a segment, and some channels' are ten seconds long)
      const live = Math.max(ms, (s.targetDuration ?? 0) * 1500 + 2000)
      if (isWhole(s) || now - s.lastSeen <= (s.live ? live : QUIET_FILM_MS)) continue
      this.end(s)
      n++
    }
    return n
  }
  /** A running session for this key */
  find (key: string) {
    const s = this.byKey.get(key)
    if (s && !s.done) { s.lastSeen = passed(); return s }
    return undefined
  }
}

/** A film ffmpeg is through with: it needs neither the provider nor the processor any more */
const isWhole = (s: HlsSession) => !s.live && !!s.proc && (s.proc.exitCode !== null || s.proc.signalCode !== null)

/** ffmpeg output options for HLS into `dir` */
export function hlsOutput (dir: string, opts: {
  live: boolean
  hevc?: boolean
  segment?: number
  /** The picture is converted, not copied; and how many of them there are in a second, if known */
  converted?: boolean
  fps?: number
  /** Cut on keyframes only, also a copied film: for a player that takes long segments, but none that begin elsewhere */
  whole?: boolean
}): string[] {
  const fmp4 = !!opts.hevc // Apple plays HEVC from fMP4 segments, not from MPEG-TS
  // A copied HEVC picture may carry Dolby Vision (profile 8: HDR10 with extra data). Apple's players
  // take Dolby Vision in HLS only as profile 5, so the extra data goes and the HDR10 picture stays.
  // A picture without it comes through unchanged.
  const strip = fmp4 && ff().bsfs.has('dovi_rpu') ? ['-bsf:v', 'dovi_rpu=strip=1'] : []
  // A copied film's segments would each run from one keyframe to the next, and films often put
  // those ten seconds apart. An iPhone takes a first segment that long, then asks for it again and
  // again and never shows it (tested: a film's 10 s first segment never played, a 7 s one only now and then,
  // 2 s at once). So a copied film is cut every 2 s, between keyframes where need be; such a
  // segment needs the one before it, and the playlist no longer says each stands alone.
  // A converted film gets a keyframe as often as that instead.
  const short = !opts.converted && !opts.live && !opts.whole
  return [
    ...strip,
    ...(opts.converted && !opts.live ? ['-g', String(Math.round(2 * (opts.fps || 24)))] : []),
    '-f', 'hls',
    '-hls_time', String(opts.segment ?? 2),
    ...(opts.live
      ? [
        '-hls_list_size', '300',
        '-hls_flags', 'delete_segments+independent_segments+omit_endlist+program_date_time',
        '-hls_delete_threshold', '5',
      ]
      : [
        '-hls_list_size',
        '0',
        '-hls_playlist_type',
        'event',
        '-hls_flags',
        short ? 'split_by_time' : 'independent_segments',
      ]),
    ...(fmp4
      ? ['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-tag:v', 'hvc1']
      : ['-hls_segment_type', 'mpegts']),
    '-hls_segment_filename', join(dir, fmp4 ? 'seg%05d.m4s' : 'seg%05d.ts'),
    join(dir, 'index.m3u8'),
  ]
}

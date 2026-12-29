// Movies, episodes, library files and recordings: everything that isn't a live tuner (catch-up comes
// through proxy.ts).
// Each viewer gets their own connection (pause/seek need it). ffmpeg steps in only when the
// client can't play the file as it is: audio converted (Dolby/DTS → AAC), container remuxed,
// or the picture transcoded (HEVC on browsers without it, or a lower quality was asked for).

//
// Here is what sends them. The rest is in files of its own: what is in a file (filmLooks.ts), how it is to be played
// (playPlan.ts), its subtitles (filmSubs.ts), and who watches what (vodSessions.ts).

import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import type { Skip } from '@broadcastr/core/lib/skips'
import { isOwnSource } from '@broadcastr/core/lib/util'
import type { Movie, Episode, Series } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import { HttpError, drained, type Ctx } from '../http/router'
import { UpstreamError } from '../net/fetch'
import { limitBackoff, isLimitStatus, isNoRoom, type Slot } from '../net/limiter'
import { ArchiveRoom } from './archiveRoom'
import { NotTheFilm, nobodyThere } from './askFilm'
import {
  videoEncodeArgs, convertOtherwise, chipFailed, audioAacArgs, PROFILES, hdrOf, toneMapFilter,
  type HdrKind, type VideoArgs,
} from './encode'
import { ff, spawnFfmpeg, kill, lastError, brokeOff, refused, refusedAsFull, type FfProc } from './ffmpeg'
import { keptAddress, noteSeen } from './filmKept'
import { FilmLanes } from './filmLanes'
import { FilmLooks } from './filmLooks'
import { FilmSubs } from './filmSubs'
import { hlsOutput, laneOf, type HlsSession, type HlsSessions } from './hls'
import { overOneConnection } from './oneConnection'
import { PlayPlans } from './playPlan'
import { keyframeAt } from './probe'
import { StreamProxy } from './proxy'
import { sendFile } from './send'
import { sendFilm } from './sendFilm'
import type { Skips } from './skips'
import { Stills } from './stills'
import { movieUrl, episodeUrl, kindOf } from './urls'
import {
  FULL, MIME, SILENCE, STOPPED, normVideo, inWords, clientName, refusedFile, serverSays, serverSaysOf, hopeless,
  isDolby5,
} from './vodInfo'
import { hasStills, type VodItem, type VodKind, type VodSession } from './vodItem'
import { VodSessions } from './vodSessions'

/**
 * A browser that has got all that is remembered of a film from some place on: if it doesn't go elsewhere within this
 * time (ms), it wants more, and the provider is asked
 */
const STAYS = 400
/**
 * A player that asks for nothing for this long has done with a film (ms): its stream goes back. Ours says when it
 * has (endLane), and Chrome, with enough in hand, ends its request and is back for more a quarter of a minute later.
 */
const BACK_IN = { ours: 30_000, others: 1500 }
/** A film that stopped before this much of it came (bytes) is a head and no picture */
const HEAD_ONLY = 64 * 1024

export class Vod {
  /** What each player reads of a provider's film, over one connection whatever it asks for at once */
  readonly films: FilmLanes
  /** iPhone playback (set by the server) */
  hls?: HlsSessions
  readonly stills = new Stills()
  /** Knows where intros and credits are (set by the server) */
  skipFinder?: Skips
  readonly proxy: StreamProxy
  /** What is in the files */
  readonly looks: FilmLooks
  /** How each is to be played, and whether there is room to convert it */
  readonly plans: PlayPlans
  readonly subs: FilmSubs
  /** Who is watching what */
  readonly watching: VodSessions

  constructor (private app: App, private queries: Queries) {
    this.films = new FilmLanes(app)
    this.proxy = new StreamProxy(app)
    this.looks = new FilmLooks(app, (slot, device) => this.films.handOn(slot, device))
    this.plans = new PlayPlans(app, this.looks, this.films, this.proxy)
    this.subs = new FilmSubs(app, this.looks)
    this.watching = new VodSessions(app, this.films, this.proxy)
  }

  // ---------------------------------------------------------------- items

  item (kind: VodKind, id: string): VodItem {
    if (kind === 'movie') {
      const m = this.queries.movie(id) as (Movie & { path?: string }) | undefined
      if (!m) throw new HttpError(404, 'This movie is no longer in the library.')
      const input = movieUrl(m, this.app.source(m.sourceId))
      return {
        kind,
        id,
        title: m.name,
        input,
        local: !!m.path,
        sourceId: m.sourceId,
        ext: (m.ext || extname(input).slice(1) || '').toLowerCase(),
        media: m.media,
        duration: m.duration,
      }
    }
    const e = this.queries.episode(id) as (Episode & { path?: string }) | undefined
    if (!e) throw new HttpError(404, 'This episode is no longer available.')
    const s = this.queries.series(e.seriesKey) as Series
    const input = episodeUrl(e, s, this.app.source(s?.sourceId ?? ''))
    return {
      kind,
      id,
      title: `${s?.name ?? ''} S${e.season}E${numberOf(e)}`,
      input,
      local: !!e.path,
      sourceId: s?.sourceId ?? '',
      ext: (e.ext || extname(input).slice(1) || '').toLowerCase(),
      media: e.media,
      duration: e.duration,
    }
  }

  /** A player says which parts of a provider's film it has played: there are pictures of those (filmKept.ts) */
  played (it: VodItem, parts: unknown) {
    if (!it.local && it.kind !== 'catchup') noteSeen(it.input, parts)
  }

  /** The picture at `t` seconds */
  still (it: VodItem, t: number, signal: AbortSignal) {
    const hdr = this.looks.known(it)?.video?.hdr
    if (!hasStills(it)) {
      if (it.local || !ff().ok) throw new HttpError(404, 'There are no preview pictures for this.')
      // A provider's film: from what is kept of it on this computer, where it has been read as far as that place
      return this.stills.get(`${it.id}|${t}`, async () => {
        const input = await keptAddress(it.input)
        return input ? { input, at: t, hdr } : null
      }, signal)
    }
    return this.stills.get(
      `${it.id}|${t}`,
      () => ({ input: it.input, at: t, hdr, userAgent: this.app.settings.userAgent }),
      signal
    )
  }

  /** Intros and credits in it. Nobody waits for these, so a server that doesn't answer only means there are none. */
  async skips (it: VodItem): Promise<Skip[]> {
    const own = it.local || isOwnSource(it.sourceId)
    // (the length a provider lists is often wrong: only the one read from the file counts)
    const duration = this.looks.known(it)?.duration ?? (own ? it.duration : undefined)
    return await this.skipFinder?.get(it, duration, own).catch(() => []) ?? []
  }

  // ---------------------------------------------------------------- serving

  /** The file as it is, with Range support (local file or provider). */
  async serveFile (ctx: Ctx, it: VodItem) {
    this.watching.checkBlocked(ctx, it)
    // (a player that doesn't say which it is: one on each device. Two TVs on the same film must not take turns)
    const lane = `${ctx.user?.id}:${ctx.query.get('lane') || `${ctx.device ?? ctx.ip}:${it.id}`}`
    const mime = MIME[it.ext] ?? 'application/octet-stream'
    if (it.local) {
      // shown in Activity like any other stream (so others can see it, and join in)
      const sess = this.watching.session(ctx, it, 'direct')
      return sendFile(ctx, it.input, mime, (n) => { sess.bytes += n })
    }
    const ctrl = new AbortController()
    const { signal } = ctrl
    ctx.res.on('close', () => ctrl.abort())
    await this.films.leaderFirst(ctx.device, it, signal).catch(() => undefined)
    if (signal.aborted) return
    const mine = this.films.laneFor(lane, ctx.device, it, ctx.user?.name)
    const { reader } = mine
    let sess: VodSession | undefined
    // (somebody's as soon as it has the stream, not from when something comes: a recording may need it before that)
    const open = () => { if (!signal.aborted) sess ??= this.watching.session(ctx, it, 'direct') }
    const backIn = ctx.query.get('lane') ? BACK_IN.ours : BACK_IN.others
    ctx.res.on('close', this.films.enter(mine, { key: lane, device: ctx.device }, backIn, open))
    if (mine.slot) open()
    try {
      await sendFilm(ctx.res, {
        reader,
        range: ctx.req.headers.range && String(ctx.req.headers.range),
        signal,
        stays: STAYS,
        guest: !!this.films.leaderOf(ctx.device),
        type: (said) => (said && !/text\/|octet/.test(said) ? said : mime),
        onBytes: (n) => { open(); if (sess) sess.bytes += n },
        // (the player asks why, before it asks for the rest)
        broken: () => { if (mine.slot?.full()) this.failed(ctx, it, FULL) },
      })
    } catch (e) {
      if (signal.aborted || ctx.res.headersSent || (e as Error).name === 'AbortError') { ctx.res.destroy(); return }
      // (what else went wrong names the provider's address, which is nobody's business)
      const server = this.looks.serverOf(it)
      const why = e instanceof NotTheFilm ? (server ? serverSays(server, e.status) : refusedFile(e.status))
        : e instanceof UpstreamError ? (server ? serverSays(server) : SILENCE)
          : (e as Error).message
      this.failed(ctx, it, why, !!server || nobodyThere(e), why === FULL || isNoRoom(e))
      const gone = e instanceof NotTheFilm && (e.status === 404 || e.status === 410)
      if (server && gone) this.looks.mediaServers?.lookAgain(it.sourceId)
      if (e instanceof NotTheFilm) throw new HttpError(isLimitStatus(e.status) ? 503 : e.status, why)
      throw e instanceof UpstreamError ? new HttpError(502, why) : e
    }
  }

  /** Where streams asked for at some place really start (`seekPoint`) */
  private seekPoints = new Map<string, { at: number, lead: number } | null>()

  /**
   * Where a stream asked for at `t` really starts. Converting the picture starts exactly there.
   * Copying it can only start on a keyframe, so that is where both picture and sound begin (for files
   * on this computer or a media server; a provider's file would cost a connection to look, so those
   * start near `t` and report `t`). Undefined: unknown, start near `t`.
   */
  async seekPoint (
    it: { id?: string, input: string, local: boolean, sourceId: string },
    t: number,
    mode: string
  ): Promise<{ at: number, lead: number } | undefined> {
    if (mode === 'transcode') return { at: t, lead: 0 }
    const key = `${it.id ?? it.input}|${t.toFixed(3)}`
    const have = this.seekPoints.get(key)
    if (have !== undefined) return have ?? undefined
    if (!it.local && !isOwnSource(it.sourceId)) {
      // A provider's film: looked up in what is kept of it on the disk, where the place has been read before (a
      // skip back, a device that joins another): no connection, and the start is then known to the picture
      const kept = await keptAddress(it.input)
      const k = kept ? await keyframeAt(kept, t, {}).catch(() => undefined) : undefined
      if (k) this.pointAt(key, k)
      return k
    }
    const k = await keyframeAt(it.input, t, { userAgent: this.app.settings.userAgent }).catch(() => undefined)
    this.pointAt(key, k ?? null)
    return k
  }
  private pointAt (key: string, k: { at: number, lead: number } | null) {
    if (this.seekPoints.size > 300) this.seekPoints.clear()
    this.seekPoints.set(key, k)
  }

  /** Why ffmpeg last gave nothing for someone's film (a stream that stays empty can't say so itself) */
  private problems = new Map<string, { why: string, at: number, final: boolean, full: boolean }>()
  /** `final`: no other way of playing it will do better, so the player stops there and says why */
  problem (userId: string, itemId: string) {
    const p = this.problems.get(`${userId}:${itemId}`)
    if (!p || Date.now() - p.at >= 60_000) return undefined
    // (`counting`: it is the provider who says so, of a stream that has ended most likely, not somebody here)
    return { why: p.why, full: p.full, final: p.final, counting: p.why === FULL }
  }
  private failed (ctx: Ctx, it: VodItem, why: string, final = false, full = why === FULL) {
    if (this.problems.size > 500) this.problems.clear()
    this.problems.set(`${ctx.user?.id}:${it.id}`, { why, at: Date.now(), final, full })
  }

  /**
   * No stream to be had for this film, as somebody else has it: noted, or the player takes it for a film it can't
   * play and tries every other way of playing it
   */
  private refusedRoom (ctx: Ctx, it: VodItem | undefined, e: unknown): never {
    if (it && isNoRoom(e)) this.failed(ctx, it, (e as Error).message, false, true)
    throw e
  }

  /** Where a programme from the archive waits for a provider that is full */
  private archiveRoom (ctx: Ctx, slot: Slot, signal: AbortSignal) {
    const { sourceId, login } = slot
    const lane = ctx.query.get('lane') ?? ''
    return new ArchiveRoom(this.app, { sourceId, login, userId: ctx.user?.id, lane, signal })
  }

  /** ffmpeg: from `t` seconds, remuxed or transcoded to fragmented MP4. */
  async serveStream (ctx: Ctx, it: VodItem) {
    this.watching.checkBlocked(ctx, it)
    const t = Math.max(0, Number(ctx.query.get('t')) || 0)
    const mode = ctx.query.get('mode') === 'transcode' ? 'transcode' : 'remux'
    const quality = ctx.query.get('q') || undefined
    const audio = Number(ctx.query.get('audio')) || 0
    // (what went wrong the last time has nothing to do with this one)
    this.problems.delete(`${ctx.user?.id}:${it.id}`)
    if (!ff().ok) {
      throw new HttpError(
        503,
        "The server can't find ffmpeg, which this file needs. Set its location in Settings → Streaming & recording."
      )
    }
    let slot: Slot | null = null
    let current: FfProc | null = null
    let closed = false
    // Listening from the start: a player that seeks again while this request still waits for the
    // provider connection (or for the keyframe search) must not be given a connection, and an
    // ffmpeg converting the whole film, for an answer nobody reads
    const gone = new AbortController()
    ctx.res.on('close', () => {
      closed = true
      gone.abort()
      kill(current)
      slot?.release()
    })
    if (!it.local) {
      if (it.kind !== 'catchup') await this.films.leaderFirst(ctx.device, it, gone.signal).catch(() => undefined)
      if (closed) return
      const label = `${ctx.user?.name ?? 'someone'}: ${it.title}`
      const ready = it.kind !== 'catchup' &&
        (this.films.guest(ctx.device, it) || this.films.handed(ctx.device, it.input, label)?.slot)
      slot = ready || await this.app.limiter.acquire(
        it.sourceId,
        label,
        { timeout: 6000, kind: 'vod', signal: gone.signal, soon: it.kind !== 'catchup' }
      ).catch((e) => closed ? null : this.refusedRoom(ctx, it, e))
    }
    if (closed || ctx.res.destroyed) { slot?.release(); return }
    const s = this.app.settings
    // (Apple's players only take HEVC that is labelled this way)
    const hevc = mode !== 'transcode' && normVideo(this.looks.known(it)?.video?.codec) === 'hevc'
    // (an HDR picture converted to H.264 is made SDR on the way)
    const video = mode === 'transcode' ? await this.looks.picture(it) : undefined
    const hdr = hdrOf(video)
    if (closed) return
    const copied = ['-c:v', 'copy', ...(hevc ? ['-tag:v', 'hvc1'] : [])]
    const burn = mode === 'transcode' ? this.subs.drawn(it, ctx.query.get('burn')) : undefined
    /** Dolby Vision's own colours couldn't be read: converted like any other picture, then */
    let plainly = false
    const convert = (sdr: HdrKind | undefined) => mode === 'transcode'
      ? videoEncodeArgs(s, quality, {
        hdr: sdr, video: plainly && video ? { ...video, ...PLAIN } : video, id: it.id, burn,
      })
      : undefined
    const http = /^https?:/i.test(it.input)
    // (catch-up is read from front to back: see serveHls)
    const straight = it.kind === 'catchup'
    let lost = false
    const input = !slot ? it.input : straight ? slot.url(it.input)
      : await overOneConnection(slot, it.input, t, () => { lost = true; kill(current) }, ctx.device)
    // Picture and sound must begin at the same instant: a browser playing a growing MP4 starts every
    // track at zero, so whichever begins later would play early by the difference.
    //   converting the picture   both are cut exactly at `t`
    //   copying it               both begin at the keyframe before `t` (found first), the sound padded
    //                            or trimmed to that instant
    //   keyframe unknown         both begin wherever the seek lands, and the file records each track's
    //                            real start (delay_moov) for the browser to honour
    const copy = mode !== 'transcode'
    const sp = await this.seekPoint(it, t, mode)
    if (closed) return
    const start = sp ? sp.at : t
    const seek = !copy ? (t > 0 ? ['-ss', String(t)] : [])
      : sp ? (sp.at > 0.01 ? ['-noaccurate_seek', '-ss', (sp.at + sp.lead).toFixed(3)] : [])
        : (t > 0 ? ['-noaccurate_seek', '-ss', String(t)] : [])
    // async=1 also fills holes in the sound with silence instead of letting it slide against the picture
    const firstPts = copy && sp && sp.at > 0.01 ? -Math.round(sp.lead * 48000) : 0
    const audioFilter = ['-af', `aresample=48000:async=1${sp ? ':first_pts=' + firstPts : ''}`]
    // (converted from the beginning, the picture may begin later than the sound: that has to be written down too)
    const exact = sp && (copy || t >= 1)
    const argsWith = (enc: VideoArgs | undefined) => [
      ...(enc?.pre ?? []),
      ...(http ? overHttp(s.userAgent) : []),
      ...(http && straight && kindOf(it.input) !== 'hls' ? ['-seekable', '0'] : []),
      ...timed(it),
      ...seek,
      '-i',
      input,
      '-map',
      enc?.map ?? '0:v:0?',
      '-map',
      `0:a:${audio}?`,
      ...(enc?.args ?? copied),
      ...audioFilter,
      ...audioAacArgs(quality && PROFILES[quality] ? PROFILES[quality].abit : '192k'),
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      // (chapters become a track of their own, and nothing is written before every track has something: in a film
      // with chapters that was at its very end)
      '-map_chapters',
      '-1',
      '-max_muxing_queue_size',
      '2048',
      '-f',
      'mp4',
      '-movflags',
      `frag_keyframe+${exact ? 'empty_moov' : 'delay_moov'}+default_base_moof+negative_cts_offsets`,
      '-frag_duration',
      '2000000',
      'pipe:1',
    ]
    // (a programme from the archive waits for a provider that is full, see archiveRoom.ts)
    const room = straight && slot ? this.archiveRoom(ctx, slot, gone.signal) : undefined
    await room?.ready()
    if (closed) return
    const sess = this.watching.session(ctx, it, mode)
    const server = this.looks.serverOf(it)
    let refusals = 0
    let toSdr = hdr
    let got = 0
    while (!closed && !lost) {
      let p: FfProc
      const enc = convert(toSdr)
      try {
        p = spawnFfmpeg(argsWith(enc), {
          label: `${it.title} (${mode}${quality ? ' ' + quality : ''})`,
          kind: mode === 'transcode' ? 'transcode' : 'remux',
        })
      } catch (e) {
        slot?.release()
        if (!ctx.res.writableEnded) ctx.res.end()
        throw e
      }
      current = p
      if (mode === 'transcode') this.plans.began('plan:' + (ctx.device ?? ctx.user?.id ?? it.id))
      p.stdout.on('data', (d: Buffer) => {
        if (lost) return
        // (said when something comes: until then it may turn out that nothing does, and that has a reason)
        if (!got) {
          room?.came()
          ctx.res.writeHead(200, {
            'content-type': 'video/mp4',
            'cache-control': 'no-store',
            'x-stream-offset': String(start),
          })
        }
        got += d.length
        sess.bytes += d.length
        if (!ctx.res.write(d)) { p.stdout.pause(); void drained(ctx.res).then(() => p.stdout.resume()) }
      })
      // (not 'exit': the last of what it wrote may still be on the way then)
      await new Promise<void>((r) => p.on('close', () => r()))
      // Broken off in the middle of a file that is right here: the player asks again, and gets it another way
      if (got && !closed && enc && it.local && brokeOff(p)) convertOtherwise(it.id, enc)
      if (got || closed || lost) break
      const err = lastError(p)
      // (a file that is right here can't be refused, whatever words are in its name)
      const refusal = !it.local && !server && refused(err)
      // The graphics chip would not do it (too many at once, a picture it doesn't know): the processor will
      if (enc && !refusal && !/No such file/i.test(err) && convertOtherwise(it.id, enc)) {
        this.app.log('warn', `${it.title}: ${chipFailed(enc)}`)
        continue
      }
      if (isDolby5(video) && !plainly && !refusal && !/No such file/i.test(err)) {
        this.app.log('warn', `${it.title}: its Dolby Vision colours couldn't be read, converting it as it is`)
        plainly = true
        continue
      }
      // Washed-out colours are better than no picture
      if (
        toSdr
        && toneMapFilter(toSdr)
        && !refusal
        && !/No such file/i.test(err)
      ) {
        this.app.log('warn', `${it.title}: making the HDR picture SDR failed, converting it as it is`)
        toSdr = undefined
        continue
      }
      // (nor would repackaging or converting it bring anything, and what ffmpeg says of it is no help)
      if (slot?.away && !server) { this.failed(ctx, it, SILENCE, true); break }
      const says = server && serverSaysOf(server, err)
      this.failed(ctx, it, says || inWords(err), !!says || (it.local && hopeless(err)))
      // When ffmpeg can't even open the input, wait and try again before giving up (unless the provider has been
      // asked often enough)
      if (room && refusedAsFull(err)) {
        if (await room.refused(458)) continue
        break
      }
      if (!refusal || refusals === 3 || slot?.full()) break
      this.app.log('warn', `${it.title}: provider refused the connection, retrying (${refusals + 1})`)
      await new Promise((r) => setTimeout(r, limitBackoff(refusals++)))
    }
    // (said last, as the player asks why: "refused" alone wouldn't tell anybody what to do)
    const full = !closed && !!slot?.full()
    if (full) this.failed(ctx, it, FULL)
    else if (!closed && lost && !got) this.failed(ctx, it, STOPPED)
    slot?.release()
    // Ended properly, the player shows what came and then asks for the rest, as it knows how long the film is. If it
    // doesn't, that would pass for all of it, and of a head alone a browser waits for more for ever.
    if (lost && got && (got < HEAD_ONLY || !this.looks.known(it)?.duration)) ctx.res.destroy()
    else if (got || closed) { if (!ctx.res.writableEnded) ctx.res.end() }
    // Nothing came at all: an answer that says so, and why. ("200 OK" and nothing was a film to a browser, for a while)
    else {
      const why = this.problems.get(`${ctx.user?.id}:${it.id}`)?.why
      throw new HttpError(full ? 503 : 502, why ?? 'Nothing came of this file.')
    }
  }

  /**
   * HLS for players without Media Source Extensions (iPhone): a movie, episode, recording or
   * catch-up from `t` seconds, copied or converted, as segments Safari plays itself.
   */
  async serveHls (ctx: Ctx, src: {
    key: string
    input: string
    local: boolean
    sourceId: string
    title: string
    item?: VodItem
    mode?: 'remux' | 'transcode'
    hevc?: boolean
    /** Where the segments are, for a TV that has no sign-in (api/routes/cast.ts) */
    links?: (session: string, file: string) => string
  }) {
    if (!this.hls) throw new HttpError(500, 'HLS is not available')
    if (src.item) this.watching.checkBlocked(ctx, src.item)
    if (!ff().ok) {
      throw new HttpError(
        503,
        "The server can't find ffmpeg, which iPhone playback needs. Set its location in Settings → Streaming & recording."
      )
    }
    const user = ctx.user!
    const t = Math.max(0, Number(ctx.query.get('t')) || 0)
    const mode = src.mode ?? (ctx.query.get('mode') === 'transcode' ? 'transcode' : 'remux')
    const quality = ctx.query.get('q') || undefined
    const audio = Number(ctx.query.get('audio')) || 0
    const lane = ctx.query.get('lane') || 'x'
    // (converted with another chip it is another stream, also from the same place)
    const how = mode === 'transcode' ? `${mode} ${this.app.settings.hwaccel}` : mode
    const key = `${src.key}|${user.id}|${how}|${quality ?? ''}|${audio}|${t}|lane=${user.id}:${lane}`
    const { hls } = this
    // Listening from the start, as in serveStream: a player that skips on while this waits needs its turn
    const gone = new AbortController()
    ctx.res.on('close', () => gone.abort())
    const sess = await hls.take(key, gone.signal, async (signal) => {
      // (only for one that is started: Safari asks for the list every few seconds, and a file that couldn't be looked
      // into was looked into again each time, on a connection of its own)
      const codec = src.item && (await this.looks.media(src.item, signal))?.video?.codec
      const hevc = src.hevc ?? (codec === 'hevc' || codec === 'h265')
      const video = mode === 'transcode' && src.item ? await this.looks.picture(src.item) : undefined
      let slot: Slot | null = null
      if (!src.local) {
        if (src.item) await this.films.leaderFirst(ctx.device, src.item, signal)
        const label = `${user.name}: ${src.title}`
        const ready = src.item &&
          (this.films.guest(ctx.device, src) || this.films.handed(ctx.device, src.input, label)?.slot)
        slot = ready || await this.app.limiter.acquire(
          src.sourceId,
          label,
          { timeout: 6000, kind: 'vod', signal, soon: !!src.item }
        ).catch((e) => this.refusedRoom(ctx, src.item, e))
      }
      const st = this.app.settings
      const id = src.item?.id ?? src.key
      // (worked out anew each time it is started: the way it failed is left out then)
      let enc: VideoArgs | undefined
      const burn = mode === 'transcode' && src.item ? this.subs.drawn(src.item, ctx.query.get('burn')) : undefined
      const convert = () => mode === 'transcode'
        ? videoEncodeArgs(st, quality, { hdr: hdrOf(video), video, id, burn })
        : undefined
      const http = /^https?:/i.test(src.input)
      let opened: HlsSession | undefined
      const { item } = src
      if (item) this.problems.delete(`${user.id}:${item.id}`)
      const lost = () => {
        const server = item && this.looks.serverOf(item)
        const why = server ? serverSays(server) : slot?.full() ? FULL : slot?.away ? SILENCE : STOPPED
        if (item) this.failed(ctx, item, why, !!server || !!slot?.away)
        if (opened) hls.breakOff(opened, why)
      }
      // (catch-up is only known by its address: counted all the same, or a recording can't ask for its stream)
      const shown = src.item ?? {
        kind: 'catchup',
        id: `cu:${createHash('sha1').update(src.key).digest('hex').slice(0, 16)}`,
        title: src.title,
        local: src.local,
        sourceId: src.sourceId,
      }
      // (a key of its own: another device may play the same film as one long request, see `session`)
      const vkey = `${user.id}:${shown.id}:${laneOf(key)}`
      // (nobody wants it any more, before it has begun or after)
      const over = new AbortController()
      signal.addEventListener('abort', () => over.abort(), { once: true })
      const room = slot && !item ? this.archiveRoom(ctx, slot, over.signal) : undefined
      try {
        await room?.ready()
        signal.throwIfAborted()
        // (catch-up has no end to jump to: it is read from front to back, see below)
        const input = !slot ? src.input
          : item ? await overOneConnection(slot, src.input, t, lost, ctx.device) : slot.url(src.input)
        // Copying the picture: start on the keyframe the player was told about (see seekPoint)
        const sp = mode === 'transcode'
          ? undefined
          : await this.seekPoint(src.item ?? { input: src.input, local: src.local, sourceId: src.sourceId }, t, mode)
        // (not known, as with a provider's film: it begins on the keyframe before `t` all the same, and so must the
        // sound, or there would be none for the first seconds)
        const seek = sp
          ? (sp.at > 0.01 ? ['-noaccurate_seek', '-ss', (sp.at + sp.lead).toFixed(3)] : [])
          : (t > 0 ? [...(mode === 'remux' ? ['-noaccurate_seek'] : []), '-ss', String(t)] : [])
        signal.throwIfAborted()
        const made = opened = hls.open(key, user.id, false, (dir) => {
          const spawn = () => spawnFfmpeg([
            ...((enc = convert())?.pre ?? []),
            ...(http ? overHttp(st.userAgent) : []),
            // Catch-up is read from front to back. Left to itself ffmpeg first jumps to the end to see how long it
            // is, on connections of their own, which a provider with one stream refuses: nothing came at all
            ...(http && !src.item ? ['-seekable', '0'] : []),
            ...(src.item ? timed(src.item) : []),
            ...seek,
            '-i', input,
            '-map', enc?.map ?? '0:v:0?', '-map', `0:a:${audio}?`,
            ...(enc?.args ?? ['-c:v', 'copy']),
            ...audioAacArgs(quality && PROFILES[quality] ? PROFILES[quality].abit : '192k'),
            '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '2048',
            ...hlsOutput(dir, {
              live: false, hevc: mode !== 'transcode' && hevc, converted: !!enc, fps: video?.fps, whole: !!src.links,
            }),
          ], {
            label: `${src.title} (${mode}${quality ? ' ' + quality : ''}, ${src.links ? 'cast' : 'iPhone'})`,
            kind: mode === 'transcode' ? 'transcode' : 'remux',
          })
          const proc = spawn()
          if (mode === 'transcode') this.plans.began('plan:' + (ctx.device ?? user.id))
          // Shows in Activity like any other movie stream
          this.watching.all.set(vkey, {
            id: vkey,
            userId: user.id,
            userName: user.name,
            kind: shown.local || isOwnSource(shown.sourceId) ? 'library' : 'vod',
            itemKind: shown.kind,
            itemId: shown.id,
            sourceId: shown.sourceId,
            title: shown.title,
            started: Date.now(),
            mode,
            bytes: 0,
            client: clientName(ctx),
            device: ctx.device,
            open: 1,
          })
          this.app.events.send({ type: 'tuners' })
          return {
            proc,
            respawn: spawn,
            // (no slot: a file that is right here, or a media server. Neither can be full, whatever words are in
            // a file's name or in what ffmpeg says of it: asked four times more, the phone heard why much later)
            full: () => !slot || !!slot.full(),
            again: (err) => room && refusedAsFull(err) ? room.refused(458) : undefined,
            began: () => room?.came(),
            through: () => slot?.release(),
            otherwise: () => {
              if (!enc || !convertOtherwise(id, enc)) return false
              this.app.log('warn', `${src.title}: ${chipFailed(enc)}`)
              return true
            },
            stop: () => {
              over.abort()
              slot?.release()
              this.watching.hlsEnds.delete(vkey)
              if (this.watching.all.delete(vkey)) this.app.events.send({ type: 'tuners' })
            },
          }
        })
        if (!made.done) this.watching.hlsEnds.set(vkey, () => hls.end(made))
        return made
      } catch (e) { slot?.release(); throw e }
    })
    return this.hls.servePlaylist(ctx, sess, this.app.auth.streamToken(user.id), src.links)
  }

}

/** How ffmpeg is to ask for something over http: again when it breaks off, and not for ever */
const overHttp = (userAgent: string) => [
  '-user_agent', userAgent,
  '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '4',
  '-rw_timeout', '20000000',
]

/** A picture that is to be taken for one like any other */
const PLAIN = { dolby5: false }

/** Files that don't say when each picture is due (AVI): ffmpeg has to work it out, or it gives up on them */
const timed = (it: VodItem) =>
  it.ext === 'avi' || /^avi/.test(it.media?.container ?? '') ? ['-fflags', '+genpts'] : []

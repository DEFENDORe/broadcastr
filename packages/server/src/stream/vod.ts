// Movies, episodes, library files and recordings: everything that isn't a live tuner (catch-up comes
// through proxy.ts).
// Each viewer gets their own connection (pause/seek need it). ffmpeg steps in only when the
// client can't play the file as it is: audio converted (Dolby/DTS → AAC), container remuxed,
// or the picture transcoded (HEVC on browsers without it, or a lower quality was asked for).

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { createHash } from 'node:crypto'
import { access, constants, readFile, stat } from 'node:fs/promises'
import { HOUR, MINUTE, isOwnSource } from '@broadcastr/core/lib/util'
import { extname } from 'node:path'
import type { ServerResponse } from 'node:http'
import type { MediaProbe, Movie, Episode, Series } from '@broadcastr/core/types'
import {
  AUDIO_LABEL, channelLabel, type ClientCaps, type PlayPlan, type AudioTrackInfo, type SubtitleInfo,
} from '@broadcastr/core/play'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import { HttpError, drained, type Ctx } from '../http/router'
import { UpstreamError } from '../net/fetch'
import { hlsOutput, laneOf, type HlsSession, type HlsSessions } from './hls'
import { ff, spawnFfmpeg, kill, lastError, brokeOff, refused, refusedAsFull, type FfProc } from './ffmpeg'
import { overOneConnection } from './oneConnection'
import { FilmLanes } from './filmLanes'
import { superseded } from './players'
import { keepsFilms, keptAddress, noteSeen, seenOf } from './filmKept'
import { NotTheFilm, nobodyThere } from './askFilm'
import { sendFilm } from './sendFilm'
import { probe, keyframeAt } from './probe'
import type { Video } from './chip'
import {
  videoEncodeArgs, convertOtherwise, chipFailed, audioAacArgs, PROFILES, hdrOf, toneMapFilter,
  type HdrKind, type VideoArgs,
} from './encode'
import type { Skip } from '@broadcastr/core/lib/skips'
import { pickAudio, pickSubtitle, type TrackWishes } from '@broadcastr/core/lib/tracks'
import { filesBeside, oldText, subsOf, vttFrom, type Sub } from './subs'
import { STRETCH, stretchOf } from './subStretch'
import type { Skips } from './skips'
import { LookAhead } from './ahead'
import { ArchiveRoom } from './archiveRoom'
import { StreamProxy } from './proxy'
import { Stills } from './stills'
import { limitBackoff, isLimitStatus, isNoRoom, type Slot } from '../net/limiter'
import { movieUrl, episodeUrl, kindOf } from './urls'
import type { Watched } from './tuners'
import { sendFile } from './send'
import {
  MIME, normVideo, plainColours, containerOf, inWords, notThere, langName, clientName,
  serverSays, serverSaysOf, hopeless, isDolby5, mayBeDolby5,
} from './vodInfo'

export type VodKind = 'movie' | 'episode'

/** What was found out about a file this long ago is asked again when it doesn't play: it may be another by now */
const OLD_LOOK = 24 * HOUR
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
/** A media server that couldn't say more about a file is left alone for this long */
const LOOK_AGAIN = 10 * MINUTE
/** …and one of a provider, who may have been busy just then */
const LOOK_SOON = MINUTE
/** A film that stopped before this much of it came (bytes) is a head and no picture */
const HEAD_ONLY = 64 * 1024

export interface VodItem {
  /** (a recording and catch-up come by here only to be converted: see `converted`) */
  kind: VodKind | 'recording' | 'catchup'
  id: string
  title: string
  input: string
  local: boolean
  sourceId: string
  ext: string
  media?: MediaProbe
  duration?: number
}

/** A converted film that a plan promised is asked for within this long, or not at all (ms) */
const PROMISED_MS = 10_000

export class Vod {
  /** What each player reads of a provider's film, over one connection whatever it asks for at once */
  readonly films: FilmLanes
  readonly sessions = new Map<string, VodSession>()
  /** iPhone playback (set by the server) */
  hls?: HlsSessions
  /** Called when an outside app finishes streaming something (set by the server: watch history) */
  onAppPlay?: (
    userId: string,
    play: NonNullable<Ctx['appPlay']> & { started: number, client?: string, device?: string },
    seconds: number
  ) => void
  /** How to end an iPhone stream, by session (other players' streams are the requests they have open) */
  private hlsEnds = new Map<string, () => void>()
  private endTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private requests = new Map<string, Set<ServerResponse>>()
  readonly stills = new Stills()
  readonly proxy: StreamProxy
  readonly ahead: LookAhead
  /** May one more video be converted? (set by the server: channels make room too.) It is counted from then on… */
  roomToConvert: (promised?: string) => Promise<boolean> = () => Promise.resolve(true)
  /** …until this is said */
  promiseOver: (promised: string) => void = () => undefined
  /** Knows where intros and credits are (set by the server) */
  skipFinder?: Skips
  /** The media servers, as far as playing needs them: a name for a message, reading one again (set by the server) */
  mediaServers?: { nameOf: (sourceId: string) => string | undefined, lookAgain: (sourceId: string) => void }
  /** The media server a film is on, as a message calls it. Undefined: a provider's film, or a file on this computer. */
  private serverOf (it: { local: boolean, sourceId: string }) {
    return it.local ? undefined : this.mediaServers?.nameOf(it.sourceId)
  }

  constructor (private app: App, private queries: Queries) {
    this.films = new FilmLanes(app)
    this.proxy = new StreamProxy(app)
    this.ahead = new LookAhead(app, (id, m) => this.remember(id, m), (slot, device) => this.films.handOn(slot, device))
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

  /**
   * What's in the file, if that is known already (asking a provider's file would take a connection). A media server
   * says little: no subtitles, nothing of how the colours are kept. What a look into the file found goes before that.
   */
  private known (it: VodItem): MediaProbe | undefined {
    const told = it.media?.video || it.media?.audio?.length ? it.media : undefined
    return (told && !fromServer(it) && !mayBeDolby5(told.video) ? told : this.looked(it.id)) ?? told
  }

  /** What a look into it found, if there was one */
  private looked (id: string): MediaProbe | undefined {
    const row = this.app.db.get<{ data: string }>('SELECT data FROM probes WHERE id = ?', id)
    const m = row && JSON.parse(row.data) as MediaProbe
    // (only its length, learned as it played, or a file that made no sense: nothing to go by)
    return m?.video || m?.audio?.length ? m : undefined
  }

  /** It didn't play as what is known of it says it should: the file may have been replaced since */
  doubt (id: string) {
    this.app.db.run('DELETE FROM probes WHERE id = ? AND fetched < ?', id, Date.now() - OLD_LOOK)
  }

  /** Files that aren't here and couldn't be looked into, and until when not to try again */
  private closed = new Map<string, number>()
  /** Is there more to find out about this one than is known? */
  private worthALook (it: VodItem) {
    if ((this.closed.get(it.id) ?? 0) > Date.now()) return false
    const known = this.known(it)
    return !known || (fromServer(it) && !this.looked(it.id)) || mayBeDolby5(known.video)
  }

  private remember (id: string, m: MediaProbe) {
    this.app.db.run(
      'INSERT OR REPLACE INTO probes (id, data, fetched) VALUES (?, ?, ?)',
      id, JSON.stringify(m), Date.now()
    )
  }

  /** Its page is open: finds out what is in the file now if that is in nobody's way. Returns whether it is known. */
  async lookAhead (it: VodItem, page: AbortSignal): Promise<boolean> {
    if (!this.worthALook(it)) return true
    if (kindOf(it.input) === 'hls' || !ff().probeOk) return false
    return !!await this.ahead.look(it, page)
  }

  /**
   * What's in the file (cached; a provider file costs one connection to probe, once). `device`: about to play it, so
   * that connection stays open for its player.
   */
  async media (it: VodItem, gone?: AbortSignal, device?: string): Promise<MediaProbe | undefined> {
    this.cant.delete(it.id)
    if (!this.worthALook(it) || kindOf(it.input) === 'hls' || !ff().probeOk) return this.known(it)
    const found = await this.ahead.join(it.id, gone, device)
    if (gone?.aborted) throw superseded()
    if (found) return found
    // Two devices want the same film at once: one look is enough for both, and takes one stream
    for (let other; (other = this.looking.get(it.id));) {
      await Promise.race([other, new Promise((r) => gone?.addEventListener('abort', r, { once: true }))])
      if (gone?.aborted) throw superseded()
      if (!this.worthALook(it)) return this.known(it)
    }
    const look = this.lookInto(it, gone, device)
    const over = look.then(() => undefined, () => undefined)
    this.looking.set(it.id, over)
    try { return await look } finally { if (this.looking.get(it.id) === over) this.looking.delete(it.id) }
  }

  /** The looks into files going on right now, by the film's id */
  private looking = new Map<string, Promise<void>>()

  private async lookInto (it: VodItem, gone?: AbortSignal, device?: string): Promise<MediaProbe | undefined> {
    const known = this.known(it)
    // A provider file costs a connection (or two, when ffprobe seeks); on a busy account try twice
    for (let attempt = 0; attempt < 2; attempt++) {
      let slot: Slot | null = null
      try {
        if (!it.local) {
          slot = await this.app.limiter.acquire(
            it.sourceId, 'probe ' + it.title, { timeout: 4000, kind: 'probe', soon: true, signal: gone }
          )
        }
        const m = await probe(slot ? await overOneConnection(slot, it.input) : it.input, {
          userAgent: this.app.settings.userAgent,
          // (what a media server said of it will do, if it takes long)
          timeout: known ? 8000 : 20_000,
          signal: gone,
        })
        this.remember(it.id, m)
        if (slot && device && !gone?.aborted) { this.films.handOn(slot, device); slot = null }
        return m
      } catch (e) {
        // (nobody waits for it any more: the stream goes to whatever that player asks for next)
        if (gone?.aborted) throw superseded()
        // (somebody else has the stream: looking again only makes it longer until whoever asked hears of it)
        if (isNoRoom(e)) break
        const said = (e as Error).message
        this.app.log('warn', `probe failed for ${it.title}: ${said}`)
        const server = this.serverOf(it)
        const why = server ? serverSaysOf(server, said) : !it.local && notThere(said) ? refusedFile(404) : undefined
        if (why) {
          this.cant.set(it.id, { why, status: notThere(said) ? 404 : 502 })
          if (server && notThere(said)) this.mediaServers?.lookAgain(it.sourceId)
          break
        }
      } finally {
        slot?.release()
      }
      if (known) { this.closed.set(it.id, Date.now() + LOOK_AGAIN); break }
      // (a file here, or on a media server of your own: asking again is no different)
      if (it.local || this.serverOf(it)) break
      await this.app.limiter.waitSettle(it.sourceId)
      await new Promise((r) => setTimeout(r, 1500))
      if (gone?.aborted) throw superseded()
      // (twice was enough for now: whoever asks for it next, or watches along, plays it by what it looks like)
      if (attempt) this.closed.set(it.id, Date.now() + LOOK_SOON)
    }
    return known
  }

  /**
   * What can't be had at all, going by the last look into it, and why: a provider lists it and hasn't got it, or
   * the media server it is on has lost it, refuses, or doesn't answer
   */
  private cant = new Map<string, { why: string, status: number }>()

  /**
   * The picture about to be converted. A file on this computer is looked at first when nothing is known
   * of it yet (a moment, once); a provider's only if it already was.
   */
  private async picture (it: VodItem): Promise<Video | undefined> {
    const m = this.known(it) ?? (it.local ? await this.media(it) : undefined)
    // Looked at by a version that didn't ask whether it was filmed sideways: the graphics chip has to know
    const ask = it.local && m?.video?.turned === undefined && /mov|mp4/.test(m?.container ?? '')
    if (!ask || this.app.settings.hwaccel === 'none') return m?.video
    return (await probe(it.input, { timeout: 5000 }).catch(() => undefined))?.video ?? m?.video
  }

  // ---------------------------------------------------------------- deciding how to play

  async plan (it: VodItem, caps: ClientCaps, opts: {
    quality?: string
    /** The sound track somebody chose; none chosen, `wishes` say which it starts with */
    audio?: number
    wishes?: TrackWishes
    force?: 'direct' | 'remux' | 'transcode'
    /** Subtitles that are pictures, to be drawn into the picture: their place in the list of subtitles */
    burn?: number
    resume?: number
    /** Aborted when the player wants something else before it is known how to play this */
    gone?: AbortSignal
    /** The device it is for, and whose: one that keeps no cookies is no device */
    device?: string
    user?: string
  }): Promise<PlayPlan> {
    const base = `/api/vod/${it.kind}/${encodeURIComponent(it.id)}`
    const resume = opts.resume
    const kind = kindOf(it.input)
    if (kind === 'hls') return { type: 'hls', url: this.proxy.url(it.input, it.sourceId), resume }
    // A file on this computer that isn't there or may not be read: said now, before anything is tried
    const unread = !it.local ? undefined
      : await access(it.input, constants.R_OK).then(() => undefined, (e: NodeJS.ErrnoException) => e.code ?? 'EIO')
    if (unread) {
      const said = unread === 'ENOENT' ? 'No such file' : /^E(ACCES|PERM)$/.test(unread) ? 'Permission denied'
        : 'Input/output error'
      throw new HttpError(404, inWords(said), 'missing')
    }
    if (!it.local) await this.films.leaderFirst(opts.device, it, opts.gone)
    const media = await this.media(it, opts.gone, opts.device)
    // (no other way of playing it will help)
    const cant = this.cant.get(it.id)
    if (cant) throw new HttpError(cant.status, cant.why, 'missing')
    const duration = media?.duration ?? it.duration
    const audioTracks: AudioTrackInfo[] = (media?.audio ?? []).map((a, i) => ({
      index: i,
      codec: a.codec,
      channels: a.channels,
      lang: a.lang,
      label: [
        a.title || langName(a.lang),
        // (ffprobe has no name for some: a film with such a sound track never played, for want of this)
        AUDIO_LABEL[a.codec] ?? (a.codec ?? '').toUpperCase(),
        channelLabel(a.channels),
      ].filter(Boolean).join(' · '),
    }))
    const subtitles: SubtitleInfo[] = this.subs(it, media).map((s, i) => ({
      index: i,
      label: [
        s.title || langName(s.lang) || `Subtitles ${i + 1}`,
        s.forced && !/forced/i.test(s.title ?? '') ? 'forced' : '',
        s.sdh && !/sdh|cc/i.test(s.title ?? '') ? 'SDH' : '',
      ].filter(Boolean).join(' · '),
      lang: s.lang,
      forced: s.forced,
      url: s.picture ? '' : `${base}/subs/${i}.vtt`,
      ...(s.picture ? { burn: true } : {}),
      // (a provider's film is never asked of the provider a second time for them: see serveSubs)
      ...(!s.picture && it.kind !== 'catchup' && (it.local ? spreadOut(s, media) : keepsFilms()) ? { kept: true } : {}),
    }))
    const audio = opts.audio ?? (opts.wishes ? pickAudio(media?.audio ?? [], opts.wishes.audioLang) : 0)
    // (by themselves only those that are text: one that is pictures converts the film, which somebody has to ask for.
    // Those come last in the list, so the place among the others is the place in all)
    const texts = subtitles.filter((s) => !s.burn)
    const wanted = opts.wishes ? pickSubtitle(texts, media?.audio?.[audio]?.lang, opts.wishes) : -1
    const subtitle = wanted < 0 ? undefined : wanted
    const a0 = media?.audio?.[audio]?.codec
    const profile = opts.quality && opts.quality !== 'original' ? PROFILES[opts.quality] : undefined
    const container = containerOf(media?.container, it.ext)
    const videoOk = shows(media, caps)
    // A browser that can play Dolby sound can do so in an MP4. In a Matroska file it says yes as well,
    // and then plays it without sound, or not at all.
    const audioOk = !a0 || (caps.audio.includes(a0) && !(container !== 'mp4' && (a0 === 'ac3' || a0 === 'eac3')))
    const tooBig = !!(profile && media?.video?.height && media.video.height > profile.height * 1.1)
    const pickedTrack = audio > 0

    let mode: 'direct' | 'remux' | 'transcode'
    let reason = ''
    const drawn = opts.burn === undefined ? undefined : this.subs(it, media)[opts.burn]
    const burn = drawn?.picture ? drawn.index : undefined
    // Subtitles that are pictures can only be shown as part of the picture: it is converted, with them in it
    if (burn !== undefined) {
      mode = 'transcode'
      reason = 'Subtitles drawn into the picture'
    }
    // (repackaged, a picture stays as it is: no help if that is what can't be played, or is to be smaller)
    else if (opts.force && !(opts.force === 'remux' && (!videoOk || tooBig))) {
      mode = opts.force
      reason = 'Chosen in the player'
    }
    // Couldn't look inside: MP4/WebM usually play as they are; anything else goes through ffmpeg
    else if (!media) {
      mode = ['mp4', 'm4v', 'webm', 'mov'].includes(it.ext) ? 'direct' : 'remux'
      reason = "Couldn't read the file's details; repackaged to be safe"
    }
    else if (!videoOk || tooBig) {
      mode = 'transcode'
      reason = tooBig
        ? `Converting to ${opts.quality}`
        : `${(media.video?.codec ?? '').toUpperCase()} video isn't supported by this player`
    }
    else if (!audioOk || pickedTrack) {
      mode = 'remux'
      reason = pickedTrack ? 'Playing the chosen audio track' : `${AUDIO_LABEL[a0!] ?? a0} sound converted to AAC`
    }
    else if (!caps.containers.includes(container)) {
      mode = 'remux'
      reason = `${container.toUpperCase()} repackaged for this player`
    }
    else mode = 'direct'

    // Without ffmpeg only direct play is possible: try it when the browser might cope, else say why
    if (mode !== 'direct' && !ff().ok) {
      const maybe = ['mp4', 'm4v', 'webm', 'mov'].includes(it.ext)
        || (!opts.force && videoOk && caps.containers.includes(container))
      if (!maybe) {
        throw new HttpError(
          503,
          `This ${it.ext ? it.ext.toUpperCase() + ' ' : ''}file needs ffmpeg to play in a browser (${reason.toLowerCase() || 'it has to be converted'}), and the server can't find ffmpeg. Set its location in Settings → Streaming & recording.`
        )
      }
      mode = 'direct'
    }

    if (mode === 'transcode') {
      if (!await this.letIn(opts.device ?? opts.user, it)) {
        if (!videoOk || burn !== undefined) throw this.noRoom()
        mode = 'remux'
        reason += ' (transcoding limit reached; picture unchanged)'
      }
    }

    // A provider's film has pictures of what was read of it while it plays, which is kept (filmKept.ts): the
    // provider is never asked for one
    const stillsOfSeen = (!this.hasStills(it) && ff().ok && !it.local && it.kind !== 'catchup'
      && this.app.settings.keepFilms) || undefined
    // (what was played of it earlier, here or on another device, is still there to make them from)
    const stillsOf = stillsOfSeen && seenOf(it.input)
    const stills = this.hasStills(it) || stillsOfSeen ? `${base}/still` : undefined
    if (mode === 'direct') {
      const url = `${base}/file`
      return {
        type: 'direct', url, duration, media, resume, audioTracks, subtitles, subtitle, stills, stillsOfSeen, stillsOf,
      }
    }
    const q = new URLSearchParams({ mode })
    if (mode === 'transcode' && opts.quality) q.set('q', opts.quality)
    if (audio) q.set('audio', String(audio))
    if (burn !== undefined && mode === 'transcode') q.set('burn', String(burn))
    // iPhone: HLS segments (it can't take a growing MP4 stream)
    if (caps.hls) {
      return {
        type: 'stream',
        url: `${base}/hls/index.m3u8?${q}`,
        offset: 0,
        duration,
        mode,
        media,
        resume,
        audioTracks,
        subtitles,
        audio: audio || undefined,
        subtitle,
        reason,
        hls: true,
        stills,
        stillsOfSeen,
        stillsOf,
      }
    }
    return {
      type: 'stream',
      url: `${base}/stream?${q}`,
      offset: 0,
      duration,
      mode,
      media,
      resume,
      audioTracks,
      subtitles,
      audio: audio || undefined,
      subtitle,
      reason,
      stills,
      stillsOfSeen,
      stillsOf,
    }
  }

  /** What a plan said would be converted for a device, until the device asks for it */
  private promised = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * May this be converted for that device? The place is its own until its ffmpeg runs (`began`), as somebody else's
   * plan may be made in between, or for as long as a player may take to ask. One place a device: it plays one thing.
   */
  private async letIn (who: string | undefined, it: VodItem): Promise<boolean> {
    const key = 'plan:' + (who ?? it.id)
    this.began(key)
    if (!await this.roomToConvert(key)) return false
    clearTimeout(this.promised.get(key))
    const timer = setTimeout(() => this.began(key), PROMISED_MS)
    timer.unref?.()
    this.promised.set(key, timer)
    return true
  }
  private began (key: string) {
    clearTimeout(this.promised.get(key))
    this.promised.delete(key)
    this.promiseOver(key)
  }

  private noRoom () {
    const max = this.app.settings.maxTranscodes
    return new HttpError(
      503,
      `The server is already transcoding ${max} stream${max > 1 ? 's' : ''}. Try again when one finishes.`
    )
  }

  /**
   * A recording or catch-up whose picture this player can't show: it is converted on the way, and fetched from
   * `url`. What is in a recording is looked up; of catch-up that would cost a connection, so there the player says
   * so once it has found out (`force`). Undefined: it plays as it is.
   */
  async converted (
    it: VodItem, caps: ClientCaps, force: boolean, url: string, who?: string
  ): Promise<PlayPlan | undefined> {
    const media = it.local ? await this.media(it) : undefined
    if ((!force && shows(media, caps)) || !ff().ok) return undefined
    if (!await this.letIn(who, it)) throw this.noRoom()
    const codec = media?.video?.codec?.toUpperCase()
    const reason = `${codec ? codec + ' video' : 'Its picture format'} isn't supported by this player`
    const { duration } = it
    return { type: 'stream', url, offset: 0, duration, mode: 'transcode', media, reason, hls: caps.hls }
  }

  /** Pictures from it while looking for a place: only where that costs no provider connection */
  private hasStills (it: VodItem) { return ff().ok && (it.local || isOwnSource(it.sourceId)) }

  /** A player says which parts of a provider's film it has played: there are pictures of those (filmKept.ts) */
  played (it: VodItem, parts: unknown) {
    if (!it.local && it.kind !== 'catchup') noteSeen(it.input, parts)
  }

  /** The picture at `t` seconds */
  still (it: VodItem, t: number, signal: AbortSignal) {
    const hdr = this.known(it)?.video?.hdr
    if (!this.hasStills(it)) {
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
    const duration = this.known(it)?.duration ?? (own ? it.duration : undefined)
    return await this.skipFinder?.get(it, duration, own).catch(() => []) ?? []
  }

  private checkBlocked (ctx: Ctx, it: VodItem) {
    if (this.app.isBlocked(ctx.user?.id, it.id, ctx.device)) {
      throw new HttpError(403, 'An admin stopped this. Press play to start it again.', 'stopped')
    }
  }

  /** Something being watched over one of this provider's connections (Tuners.films) */
  watched (sourceId: string): Watched | undefined {
    const sess = [...this.sessions.values()].find((x) => x.sourceId === sourceId && x.open > 0)
    if (sess) {
      return { kind: 'vod', title: sess.title, itemId: sess.itemId, users: sess.userId ? [sess.userId] : [], sourceId }
    }
    const users = this.proxy.watchers(sourceId)
    return users && { kind: 'catchup', title: 'What you are watching', users, sourceId }
  }

  /** Ends what `watched` gave, for a recording */
  endWatched (w: Watched, why: string) {
    if (w.kind === 'vod') {
      // (on every device that watches it: together they may have it over the one stream)
      const all = [...this.sessions.values()].filter((x) =>
        x.sourceId === w.sourceId && x.itemId === w.itemId && x.open > 0)
      for (const sess of all) this.stopSession(sess.id, 'A recording', why)
      return
    }
    for (const u of w.users) {
      this.app.events.send({ type: 'stopped', kind: 'catchup', sourceId: w.sourceId, by: 'A recording', why }, u)
    }
    this.proxy.end(w.sourceId)
  }

  /**
   * The device that leads goes on to another film (`it`): what those who follow it still have open of the last one
   * ends, whichever way they play it. Each used to wait for the other: this one for the stream, they for its film.
   */
  goAlong (devices: string[], it?: VodItem) {
    this.films.goAlong(devices, it?.input)
    if (!devices.length) return
    for (const sess of [...this.sessions.values()]) {
      if (sess.kind !== 'vod' || !devices.includes(sess.device ?? '') || sess.itemId === it?.id) continue
      this.hlsEnds.get(sess.id)?.()
      for (const res of this.requests.get(sess.id) ?? []) if (sess.open > 0) res.destroy()
    }
  }

  /**
   * End a movie/episode stream (an admin, or a recording: `why`); its player is told not to reconnect. Only that
   * device's: another one of the profile may be playing the same film. A recording needs the stream they all play
   * it from, so then all of them are told.
   */
  stopSession (id: string, by: string, why?: string) {
    const sess = this.sessions.get(id)
    if (!sess) return false
    const device = why ? undefined : sess.device
    if (sess.userId) {
      this.app.blockFor(sess.userId, sess.itemId, device)
      this.app.events.send(sess.itemKind === 'catchup'
        ? { type: 'stopped', kind: 'catchup', sourceId: sess.sourceId, by, why }
        : { type: 'stopped', kind: 'vod', itemId: sess.itemId, by, why }, sess.userId, device)
    }
    // Every open request of that player for that item (range requests, the ffmpeg stream)
    for (const res of this.requests.get(id) ?? []) res.destroy()
    this.hlsEnds.get(id)?.()
    return true
  }

  // ---------------------------------------------------------------- serving

  /**
   * One entry per person, device and movie/episode while it plays. A player makes many requests (seeking,
   * range reads); they all count towards the same session, which ends a few seconds after the last.
   */
  private session (ctx: Ctx, it: VodItem, mode: string) {
    const key = `${ctx.user?.id ?? ctx.ip}:${it.id}:${ctx.device ?? ''}`
    let s = this.sessions.get(key)
    if (!s) {
      s = {
        id: key,
        userId: ctx.user?.id,
        userName: ctx.user?.name,
        kind: it.local || isOwnSource(it.sourceId) ? 'library' : 'vod',
        itemKind: it.kind,
        itemId: it.id,
        sourceId: it.sourceId,
        title: it.title,
        started: Date.now(),
        mode,
        bytes: 0,
        client: clientName(ctx),
        device: ctx.device,
        open: 0,
      }
      this.sessions.set(key, s)
      this.app.events.send({ type: 'tuners' })
    }
    if (ctx.appPlay) s.appPlay = ctx.appPlay
    const sess = s
    sess.mode = mode
    sess.open++
    clearTimeout(this.endTimers.get(key))
    const reqs = this.requests.get(key) ?? new Set()
    reqs.add(ctx.res)
    this.requests.set(key, reqs)
    ctx.res.on('close', () => {
      reqs.delete(ctx.res)
      sess.open--
      if (sess.open <= 0) {
        const timer = setTimeout(() => {
          // (a timer that has run still holds what it was to do, and with that the whole request)
          if (this.endTimers.get(key) === timer) this.endTimers.delete(key)
          if (sess.open > 0 || this.sessions.get(key) !== sess) return
          this.sessions.delete(key)
          this.requests.delete(key)
          // Outside apps keep no history of their own: count what they streamed here
          if (sess.appPlay && sess.userId) {
            const secs = Math.round((Date.now() - 8000 - sess.started) / 1000)
            this.onAppPlay?.(
              sess.userId,
              { ...sess.appPlay, started: sess.started, client: sess.client, device: sess.device },
              secs
            )
          }
          this.app.events.send({ type: 'tuners' })
        }, 8000)
        timer.unref?.()
        this.endTimers.set(key, timer)
      }
    })
    return sess
  }

  /** The file as it is, with Range support (local file or provider). */
  async serveFile (ctx: Ctx, it: VodItem) {
    this.checkBlocked(ctx, it)
    // (a player that doesn't say which it is: one on each device. Two TVs on the same film must not take turns)
    const lane = `${ctx.user?.id}:${ctx.query.get('lane') || `${ctx.device ?? ctx.ip}:${it.id}`}`
    const mime = MIME[it.ext] ?? 'application/octet-stream'
    if (it.local) {
      // shown in Activity like any other stream (so others can see it, and join in)
      const sess = this.session(ctx, it, 'direct')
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
    const open = () => { if (!signal.aborted) sess ??= this.session(ctx, it, 'direct') }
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
      const server = this.serverOf(it)
      const why = e instanceof NotTheFilm ? (server ? serverSays(server, e.status) : refusedFile(e.status))
        : e instanceof UpstreamError ? (server ? serverSays(server) : SILENCE)
          : (e as Error).message
      this.failed(ctx, it, why, !!server || nobodyThere(e), why === FULL || isNoRoom(e))
      const gone = e instanceof NotTheFilm && (e.status === 404 || e.status === 410)
      if (server && gone) this.mediaServers?.lookAgain(it.sourceId)
      if (e instanceof NotTheFilm) throw new HttpError(isLimitStatus(e.status) ? 503 : e.status, why)
      throw e instanceof UpstreamError ? new HttpError(502, why) : e
    }
  }

  /** ffmpeg: from `t` seconds, remuxed or transcoded to fragmented MP4. */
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

  async serveStream (ctx: Ctx, it: VodItem) {
    this.checkBlocked(ctx, it)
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
    const hevc = mode !== 'transcode' && normVideo(this.known(it)?.video?.codec) === 'hevc'
    // (an HDR picture converted to H.264 is made SDR on the way)
    const video = mode === 'transcode' ? await this.picture(it) : undefined
    const hdr = hdrOf(video)
    if (closed) return
    const copied = ['-c:v', 'copy', ...(hevc ? ['-tag:v', 'hvc1'] : [])]
    const burn = mode === 'transcode' ? this.drawn(it, ctx.query.get('burn')) : undefined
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
      ...(http
        ? [
          '-user_agent',
          s.userAgent,
          '-reconnect',
          '1',
          '-reconnect_streamed',
          '1',
          '-reconnect_delay_max',
          '4',
          '-rw_timeout',
          '20000000',
        ]
        : []),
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
    const sess = this.session(ctx, it, mode)
    const server = this.serverOf(it)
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
      if (mode === 'transcode') this.began('plan:' + (ctx.device ?? ctx.user?.id ?? it.id))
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
    if (lost && got && (got < HEAD_ONLY || !this.known(it)?.duration)) ctx.res.destroy()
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
  }) {
    if (!this.hls) throw new HttpError(500, 'HLS is not available')
    if (src.item) this.checkBlocked(ctx, src.item)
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
      const codec = src.item && (await this.media(src.item, signal))?.video?.codec
      const hevc = src.hevc ?? (codec === 'hevc' || codec === 'h265')
      const video = mode === 'transcode' && src.item ? await this.picture(src.item) : undefined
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
      const burn = mode === 'transcode' && src.item ? this.drawn(src.item, ctx.query.get('burn')) : undefined
      const convert = () => mode === 'transcode'
        ? videoEncodeArgs(st, quality, { hdr: hdrOf(video), video, id, burn })
        : undefined
      const http = /^https?:/i.test(src.input)
      let opened: HlsSession | undefined
      const { item } = src
      if (item) this.problems.delete(`${user.id}:${item.id}`)
      const lost = () => {
        const server = item && this.serverOf(item)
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
            ...(http
              ? [
                '-user_agent',
                st.userAgent,
                '-reconnect',
                '1',
                '-reconnect_streamed',
                '1',
                '-reconnect_delay_max',
                '4',
                '-rw_timeout',
                '20000000',
              ]
              : []),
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
              live: false, hevc: mode !== 'transcode' && hevc, converted: !!enc, fps: video?.fps,
            }),
          ], {
            label: `${src.title} (${mode}${quality ? ' ' + quality : ''}, iPhone)`,
            kind: mode === 'transcode' ? 'transcode' : 'remux',
          })
          const proc = spawn()
          if (mode === 'transcode') this.began('plan:' + (ctx.device ?? user.id))
          // Shows in Activity like any other movie stream
          this.sessions.set(vkey, {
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
              this.hlsEnds.delete(vkey)
              if (this.sessions.delete(vkey)) this.app.events.send({ type: 'tuners' })
            },
          }
        })
        if (!made.done) this.hlsEnds.set(vkey, () => hls.end(made))
        return made
      } catch (e) { slot?.release(); throw e }
    })
    return this.hls.servePlaylist(ctx, sess, this.app.auth.streamToken(user.id))
  }

  /** The subtitles a film can be played with: its own tracks, and the files beside one from a library folder */
  private subs (it: VodItem, media: MediaProbe | undefined): Sub[] {
    const ours = it.local && (it.kind === 'movie' || it.kind === 'episode')
    return subsOf(media, ours ? filesBeside(it.input) : [])
  }

  /** The track a player asks to have drawn into the picture, if the film has one of that number that is pictures */
  private drawn (it: VodItem, asked: string | null): number | undefined {
    const n = asked === null ? NaN : Number(asked)
    return this.subs(it, this.known(it)).some((s) => s.picture && s.index === n) ? n : undefined
  }

  /** A text subtitle track, or a subtitle file beside the film, as WebVTT. */
  async serveSubs (ctx: Ctx, it: VodItem, index: number) {
    const media = await this.media(it)
    const sub = this.subs(it, media)[index]
    if (!sub || sub.picture) throw new HttpError(404, 'No such subtitle track')
    if (ctx.res.destroyed) return
    if (sub.file) { await this.sendSubFile(ctx, it, sub.file, sub.lang); return }
    if (it.local && ctx.query.get('kept') === '1' && spreadOut(sub, media)) return this.sendStretch(ctx, it, sub, media)
    // A provider's film, from what was read of it while it plays (filmKept.ts): the stretch from `t` on, as far
    // as it was read. The provider isn't asked, so a film on its one stream has subtitles too.
    if (!it.local && ctx.query.get('kept') === '1') {
      const from = Math.max(0, Number(ctx.query.get('t')) || 0)
      // (the next minute or two: the player asks again in a moment. Asked for all of it, ffmpeg went through every
      // gigabyte that was kept from there on, over and over, on the thread that has the channels too)
      const length = media?.duration ?? it.duration
      const kept = await keptAddress(it.input, length ? 2 * STRETCH / length : 1 / 40)
      ctx.res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' })
      if (!kept || ctx.res.destroyed) { ctx.res.end('WEBVTT\n\n'); return }
      const ff = spawnFfmpeg(
        // (with the film's own times: the player knows where its picture's clock begins)
        [
          ...(from ? ['-ss', String(from)] : []), '-copyts', '-i', kept,
          '-map', `0:${sub.index}`, '-f', 'webvtt', 'pipe:1',
        ],
        { label: 'subtitles ' + it.title, kind: 'remux' }
      )
      ctx.res.on('close', () => kill(ff))
      // (where what was read ends, ffmpeg ends: what it had found by then is the answer)
      ff.on('close', () => ctx.res.end())
      ff.stdout.pipe(ctx.res, { end: false })
      return
    }
    let slot: Slot | null = null
    let p: FfProc | null = null
    const gone = new AbortController()
    ctx.res.on('close', () => { gone.abort(); kill(p); slot?.release() })
    if (!it.local) {
      // Never in the film's way: whoever skips has to get the stream, not this
      slot = await this.app.limiter.spare(it.sourceId, 'subtitles ' + it.title, 'probe', gone.signal) ?? null
      if (gone.signal.aborted) { slot?.release(); return }
      if (!slot) {
        throw new HttpError(409, 'Your provider has no stream to spare for the subtitles while the film plays.')
      }
    }
    const t = Math.max(0, Number(ctx.query.get('t')) || 0)
    const input = slot ? await overOneConnection(slot, it.input, t) : it.input
    if (gone.signal.aborted) return
    const http = /^https?:/i.test(it.input)
    const args = [
      ...(http ? ['-user_agent', this.app.settings.userAgent] : []),
      ...(t ? ['-ss', String(t)] : []),
      '-copyts',
      '-i',
      input,
      '-map',
      `0:${sub.index}`,
      '-f',
      'webvtt',
      'pipe:1',
    ]
    try {
      p = spawnFfmpeg(args, { label: 'subtitles ' + it.title, kind: 'remux' })
    } catch (e) {
      slot?.release()
      throw e
    }
    // (not kept by the browser: broken off in the middle, it would be all there ever is)
    ctx.res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' })
    p.on('close', () => { slot?.release() })
    // (counted from `t`, where the converted film's own clock begins: see vttFrom)
    p.stdout.pipe(vttFrom(t)).pipe(ctx.res)
  }

  /**
   * The lines of the next minute of a film on this computer, with the film's own times, as with a provider's film.
   * `x-subs-to`: how far that is (s), so the player knows when to ask for more.
   */
  private async sendStretch (ctx: Ctx, it: VodItem, sub: Sub, media: MediaProbe | undefined) {
    const from = Math.max(0, Number(ctx.query.get('t')) || 0)
    const part = await stretchOf(it.input, from, media?.duration ?? it.duration)
    if (!part) throw new HttpError(404, 'The file is missing from disk.')
    if (ctx.res.destroyed) { part.done(); return }
    let p: FfProc
    try {
      p = spawnFfmpeg(
        [
          ...(from ? ['-ss', String(from)] : []), '-copyts', '-i', part.address,
          '-map', `0:${sub.index}`, '-f', 'webvtt', 'pipe:1',
        ],
        { label: 'subtitles ' + it.title, kind: 'remux' }
      )
    } catch (e) { part.done(); throw e }
    ctx.res.on('close', () => kill(p))
    // (where the stretch ends the file does, for ffmpeg: what it had by then is the answer)
    p.on('close', () => { part.done(); ctx.res.end() })
    ctx.res.writeHead(200, {
      'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store', 'x-subs-to': part.to.toFixed(1),
    })
    p.stdout.pipe(ctx.res, { end: false })
  }

  /** A subtitle file beside a film, as WebVTT: from `?t=` on, counted from there, as a converted film is */
  private async sendSubFile (ctx: Ctx, it: VodItem, file: string, lang?: string) {
    const t = Math.max(0, Number(ctx.query.get('t')) || 0)
    // (nobody's subtitles are bigger than this: ffmpeg may see what it makes of such a file)
    const small = await stat(file).then((f) => f.size < 20_000_000, () => false)
    const text = small ? oldText(await readFile(file), lang) : undefined
    if (ctx.res.destroyed) return
    const kind = extname(file).slice(1).toLowerCase()
    const input = text === undefined ? file : 'pipe:0'
    const format = text === undefined ? [] : ['-f', kind === 'vtt' ? 'webvtt' : kind === 'ssa' ? 'ass' : kind]
    const p = spawnFfmpeg(
      [
        ...(t ? ['-ss', String(t)] : []), '-copyts', ...format, '-i', input,
        '-map', '0:s:0', '-f', 'webvtt', 'pipe:1',
      ],
      { label: 'subtitles ' + it.title, kind: 'remux' },
      text !== undefined
    )
    // (it may end before it has read all of it)
    p.stdin?.on('error', () => undefined)
    p.stdin?.end(text)
    ctx.res.on('close', () => kill(p))
    ctx.res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' })
    p.stdout.pipe(vttFrom(t)).pipe(ctx.res)
  }
}

/** On a media server (Plex, Jellyfin, Emby) */
const fromServer = (it: VodItem) => !it.local && isOwnSource(it.sourceId)

/**
 * Can this player show the picture as it is? (An iPhone gets segments, and those take nothing but H.264 and HEVC:
 * what it plays in other files is no help.) Nothing known of it: it may try.
 */
function shows (media: MediaProbe | undefined, caps: ClientCaps) {
  if (!media?.video) return true
  // (converted where that can be done properly; else it is played as it is, as ever)
  if (isDolby5(media.video) && ff().filters.has('tonemapx')) return false
  const v = normVideo(media.video.codec)
  return caps.video.includes(v) && plainColours(v, media.video.pixFmt, caps.video)
    && (!caps.hls || v === 'h264' || v === 'hevc')
}

/** A picture that is to be taken for one like any other */
const PLAIN = { dolby5: false }

/**
 * Are these subtitles spread out over the whole of a file (Matroska), so that all of it has to be read for them?
 * Then they are asked for a stretch at a time. (An MP4 has a list of where each line is.)
 */
const spreadOut = (s: Sub, media: MediaProbe | undefined) =>
  s.index !== undefined && !s.picture && /matroska|webm/.test(media?.container ?? '')

/** Files that don't say when each picture is due (AVI): ffmpeg has to work it out, or it gives up on them */
const timed = (it: VodItem) =>
  it.ext === 'avi' || /^avi/.test(it.media?.container ?? '') ? ['-fflags', '+genpts'] : []

/** Why a provider wouldn't hand out a file, in words */
const FULL = 'Your provider says all its streams are in use. If nothing else is playing, give it two minutes before you ' +
  'try again: it may not have noticed yet that the last one ended.'
/** Nobody was there when it was asked for */
const SILENCE = "Your provider didn't answer."
const STOPPED = 'Your provider stopped sending this film. Try again in a few minutes.'
const refusedFile = (status: number) =>
  isLimitStatus(status) ? FULL
    : status === 404 || status === 410 ? "Your provider lists this, but doesn't have the file."
      : status >= 500 ? `Your provider has trouble with this file (it answered ${status}).`
        : `Your provider refused the file (it answered ${status}).`

export interface VodSession {
  id: string
  userId?: string
  userName?: string
  kind: string
  itemKind: string
  itemId: string
  /** Where it streams from (a provider's connections are limited) */
  sourceId: string
  title: string
  started: number
  mode: string
  bytes: number
  client?: string
  device?: string
  open: number
  /** Streamed to an outside app (counted in watch history when it ends) */
  appPlay?: Ctx['appPlay']
}

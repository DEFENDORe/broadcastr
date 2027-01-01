// How a movie, an episode, a recording or catch-up is to be played on a device: as it is, repackaged, or converted,
// going by what is in the file and what the player says it can show. And whether there is room to convert it.

import type { MediaProbe } from '@broadcastr/core/types'
import { access, constants } from 'node:fs/promises'
import {
  AUDIO_LABEL, channelLabel, type ClientCaps, type PlayPlan, type AudioTrackInfo, type SubtitleInfo,
} from '@broadcastr/core/play'
import { pickAudio, pickSubtitle, type TrackWishes } from '@broadcastr/core/lib/tracks'
import type { App } from '../app'
import { HttpError } from '../http/router'
import { PROFILES } from './encode'
import { ff } from './ffmpeg'
import { keepsFilms, seenOf } from './filmKept'
import type { FilmLanes } from './filmLanes'
import type { FilmLooks } from './filmLooks'
import { filmSubs, spreadOut } from './filmSubs'
import type { StreamProxy } from './proxy'
import { kindOf } from './urls'
import { containerOf, inWords, isDolby5, langName, normVideo, plainColours } from './vodInfo'
import { hasStills, type VodItem } from './vodItem'

/** A converted film that a plan promised is asked for within this long, or not at all (ms) */
const PROMISED_MS = 10_000

export class PlayPlans {
  /** May one more video be converted? (set by the server: channels make room too.) It is counted from then on… */
  roomToConvert: (promised?: string) => Promise<boolean> = () => Promise.resolve(true)
  /** …until this is said */
  promiseOver: (promised: string) => void = () => undefined

  constructor (
    private app: App, private looks: FilmLooks, private films: FilmLanes, private proxy: StreamProxy
  ) {}

  async of (it: VodItem, caps: ClientCaps, opts: {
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
    const media = await this.looks.media(it, opts.gone, opts.device)
    // (no other way of playing it will help)
    const cant = this.looks.cant.get(it.id)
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
    const subtitles: SubtitleInfo[] = filmSubs(it, media).map((s, i) => ({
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
    // (a small stick's chip stops at 1080p: a larger picture it can't show at all)
    const most = tallest(media, caps)
    const tooTall = (media?.video?.height ?? 0) > most
    const asked = opts.quality && opts.quality !== 'original' ? opts.quality : undefined
    const fits = !tooTall || (asked && PROFILES[asked]?.height <= most)
    const quality = fits ? asked : most >= 1080 ? '1080p' : '720p'
    const profile = quality ? PROFILES[quality] : undefined
    const container = containerOf(media?.container, it.ext)
    const videoOk = shows(media, caps)
    // A browser that can play Dolby sound can do so in an MP4. In a Matroska file it says yes as well,
    // and then plays it without sound, or not at all.
    const audioOk = !a0 || (caps.audio.includes(a0)
      && !(!caps.own && container !== 'mp4' && (a0 === 'ac3' || a0 === 'eac3')))
    const tooBig = tooTall || !!(profile && media?.video?.height && media.video.height > profile.height * 1.1)
    const pickedTrack = audio > 0 && !caps.own

    let mode: 'direct' | 'remux' | 'transcode'
    let reason = ''
    const drawn = opts.burn === undefined ? undefined : filmSubs(it, media)[opts.burn]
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
        ? (!fits ? "This device can't show a picture that large" : `Converting to ${quality}`)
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
        if (!videoOk || tooTall || burn !== undefined) throw this.noRoom()
        mode = 'remux'
        reason += ' (transcoding limit reached; picture unchanged)'
      }
    }

    // A provider's film has pictures of what was read of it while it plays, which is kept (filmKept.ts): the
    // provider is never asked for one
    const stillsOfSeen = (!hasStills(it) && ff().ok && !it.local && it.kind !== 'catchup'
      && this.app.settings.keepFilms) || undefined
    // (what was played of it earlier, here or on another device, is still there to make them from)
    const stillsOf = stillsOfSeen && seenOf(it.input)
    const stills = hasStills(it) || stillsOfSeen ? `${base}/still` : undefined
    if (mode === 'direct') {
      const url = `${base}/file`
      return {
        type: 'direct', url, duration, media, resume, audioTracks, audio: audio || undefined, subtitles, subtitle,
        stills, stillsOfSeen, stillsOf,
      }
    }
    const q = new URLSearchParams({ mode })
    if (mode === 'transcode' && quality) q.set('q', quality)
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
  async letIn (who: string | undefined, it: VodItem): Promise<boolean> {
    const key = 'plan:' + (who ?? it.id)
    this.began(key)
    if (!await this.roomToConvert(key)) return false
    clearTimeout(this.promised.get(key))
    const timer = setTimeout(() => this.began(key), PROMISED_MS)
    timer.unref?.()
    this.promised.set(key, timer)
    return true
  }
  began (key: string) {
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
    const media = it.local ? await this.looks.media(it) : undefined
    if ((!force && shows(media, caps)) || !ff().ok) return undefined
    if (!await this.letIn(who, it)) throw this.noRoom()
    const codec = media?.video?.codec?.toUpperCase()
    const reason = `${codec ? codec + ' video' : 'Its picture format'} isn't supported by this player`
    const { duration } = it
    return { type: 'stream', url, offset: 0, duration, mode: 'transcode', media, reason, hls: caps.hls }
  }
}

/** The tallest picture of this kind the player can show. Anything but a number says nothing. */
function tallest (media: MediaProbe | undefined, caps: ClientCaps) {
  const most = Number(caps.tallest?.[normVideo(media?.video?.codec)])
  return most > 0 ? most : Infinity
}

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

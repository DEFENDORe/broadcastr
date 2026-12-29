// The subtitles of a movie or an episode, as WebVTT: a track in its file, a file beside it, or the lines of what was
// read of a provider's film. Which there are is in subs.ts.

import type { MediaProbe } from '@broadcastr/core/types'
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type { App } from '../app'
import { HttpError, type Ctx } from '../http/router'
import type { Slot } from '../net/limiter'
import { kill, spawnFfmpeg, type FfProc } from './ffmpeg'
import { keptAddress } from './filmKept'
import type { FilmLooks } from './filmLooks'
import { overOneConnection } from './oneConnection'
import { filesBeside, oldText, subsOf, vttFrom, type Sub } from './subs'
import { STRETCH, stretchOf } from './subStretch'
import type { VodItem } from './vodItem'

/** The subtitles a film can be played with: its own tracks, and the files beside one from a library folder */
export function filmSubs (it: VodItem, media: MediaProbe | undefined): Sub[] {
  const ours = it.local && (it.kind === 'movie' || it.kind === 'episode')
  return subsOf(media, ours ? filesBeside(it.input) : [])
}

/**
 * Are these subtitles spread out over the whole of a file (Matroska), so that all of it has to be read for them?
 * Then they are asked for a stretch at a time. (An MP4 has a list of where each line is.)
 */
export const spreadOut = (s: Sub, media: MediaProbe | undefined) =>
  s.index !== undefined && !s.picture && /matroska|webm/.test(media?.container ?? '')

export class FilmSubs {
  constructor (private app: App, private looks: FilmLooks) {}

  /** The track a player asks to have drawn into the picture, if the film has one of that number that is pictures */
  drawn (it: VodItem, asked: string | null): number | undefined {
    const n = asked === null ? NaN : Number(asked)
    return filmSubs(it, this.looks.known(it)).some((s) => s.picture && s.index === n) ? n : undefined
  }

  /** A text subtitle track, or a subtitle file beside the film, as WebVTT. */
  async serve (ctx: Ctx, it: VodItem, index: number) {
    const media = await this.looks.media(it)
    const sub = filmSubs(it, media)[index]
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

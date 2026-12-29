// What a Chromecast plays (cast/casts.ts says when): a channel, a film, an episode, a recording or a programme from the
// archive, made ready as something its player can show, and handed to it by an address only it was told.
//
// The TV has no sign-in. Whoever started it is asked for: their locks, their profile's settings, their history.

import type { ClientCaps } from '@broadcastr/core/play'
import type { RemoteItem } from '@broadcastr/core/remote'
import { episodeLabel } from '@broadcastr/core/lib/episodeNumbers'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { CastFor, CastMedia, CastTitle } from '../../cast/casts'
import { HttpError, type Ctx } from '../../http/router'
import { archiveUrl } from '../../stream/urls'
import { normVideo } from '../../stream/vodInfo'
import type { Api } from './context'
import { endLane, liveHls } from './hls'
import { archived, recorded } from './items'

const HLS = 'application/vnd.apple.mpegurl'
/** The first ones, and the plain HD one of today, show nothing but H.264. Any other is tried with HEVC. */
const PLAIN = /^Chromecast( HD)?$/i

const caps = (model: string): ClientCaps => ({
  video: PLAIN.test(model) ? ['h264'] : ['h264', 'hevc', 'hevc-10'],
  audio: ['aac', 'mp3'],
  containers: ['mp4'],
  mse: false,
  ts: false,
  hls: true,
})

export function castRoutes (api: Api) {
  const { r, app, s, me, viewer, checkParental } = api

  const lane = (device: string) => device.replace(/\W/g, '-')
  /** A request of the TV's, as one of whoever started it */
  const as = (ctx: Ctx, owner: Ctx, on: CastFor, query: Record<string, string> = {}): Ctx => ({
    ...ctx,
    // (what it is called in Activity, and in the log)
    req: Object.create(ctx.req, { headers: { value: { ...ctx.req.headers, 'user-agent': on.name } } }),
    user: owner.user,
    device: on.device,
    query: new URLSearchParams({ ...query, lane: lane(on.device) }),
  })
  const gone = (what: string) => new HttpError(404, `That ${what} is no longer available.`)

  const channelOf = (id: string) => {
    const ch = s.queries.channel(id)
    if (!ch) throw gone('channel')
    return ch
  }
  const recordingOf = (id: string) => {
    const rec = s.recorder.get(id)
    if (!rec) throw gone('recording')
    return rec
  }

  const title = (ctx: Ctx, item: RemoteItem): CastTitle => {
    const { kind, id } = item
    checkParental(ctx, kind, id)
    if (kind === 'live' || kind === 'catchup') {
      const ch = channelOf(id)
      const past = kind === 'catchup'
      const play = { kind, itemId: id, groupId: id, title: ch.name, sub: past ? item.title : undefined, image: ch.logo }
      return {
        title: past ? item.title || ch.name : ch.name,
        sub: past ? ch.name : 'Live',
        live: !past,
        duration: past ? (item.stop! - item.start!) / 1000 : 0,
        play,
      }
    }
    if (kind === 'recording') {
      const rec = recordingOf(id)
      return {
        title: rec.title, sub: rec.channelName, live: false, duration: recorded(s, rec).duration ?? 0,
        play: { kind, itemId: id, groupId: id, title: rec.title },
      }
    }
    if (kind === 'movie') {
      const movie = s.queries.movie(id)
      if (!movie) throw gone('movie')
      const name = displayTitle(movie.name)
      return {
        title: name, sub: '', live: false, duration: s.vod.item('movie', id).duration ?? 0,
        play: { kind, itemId: id, groupId: id, title: name, image: movie.poster },
      }
    }
    const episode = s.queries.episode(id)
    const series = episode && s.queries.series(episode.seriesKey)
    if (!episode || !series) throw gone('episode')
    const name = displayTitle(series.name)
    const sub = `${episodeLabel(episode)} · ${episode.title}`
    return {
      title: name, sub, live: false, duration: s.vod.item('episode', id).duration ?? 0,
      play: { kind: 'episode', itemId: id, groupId: series.id, title: name, sub, image: series.poster },
    }
  }

  // ---------------------------------------------------------------- Made ready

  /** The parts of a playlist are fetched by the TV's own address too: it has no other */
  const links = (key: string) => (session: string, file: string) => `/api/cast/${key}/part/${session}/${file}`
  const keyOf = (ctx: Ctx) => ctx.params.key
  const part = (ctx: Ctx, owner: Ctx, name: string) => {
    const [session, file = ''] = name.split('/')
    return s.hls.serveSegment(ctx, session, file, me(owner).id)
  }

  const live = async (owner: Ctx, item: RemoteItem, on: CastFor): Promise<CastMedia> => {
    const ch = channelOf(item.id)
    const label = `${me(owner).name}: ${ch.name} (${on.name})`
    const can = caps(on.model).video
    const chosen = s.userdata.prefs(me(owner).id).streamQuality
    let profile = on.convert ? '1080p' : chosen && chosen !== 'original' ? chosen : 'original'
    let t = await s.tuners.open(ch, profile, { label })
    const codec = normVideo(t.mediaSummary().videoCodec)
    if (profile === 'original' && codec && !can.includes(codec)) {
      profile = '1080p'
      t = await s.tuners.open(ch, profile, { label })
    }
    const session = liveHls(api, as(owner, owner, on), ch, t, profile, lane(on.device))
    const hevc = normVideo(t.mediaSummary().videoCodec) === 'hevc'
    return {
      file: 'index.m3u8',
      type: HLS + (hevc ? '#fmp4' : ''),
      whole: false,
      offset: 0,
      start: 0,
      converted: profile !== 'original',
      serve: (ctx, _file, name) => name ? part(ctx, owner, name)
        : s.hls.servePlaylist(as(ctx, owner, on), session, '', links(keyOf(ctx))),
    }
  }

  type Film = RemoteItem & { kind: 'movie' | 'episode' }
  const film = async (owner: Ctx, item: Film, on: CastFor): Promise<CastMedia> => {
    const u = me(owner)
    const it = s.vod.item(item.kind, item.id)
    const prefs = s.userdata.prefs(u.id)
    const had = s.userdata.progress(u.id, item.id)
    const from = on.at ?? (had && had.position > 10 && had.position < had.duration - 30 ? had.position : 0)
    const plan = await s.vod.plans.of(it, caps(on.model), {
      quality: prefs.streamQuality,
      device: on.device,
      user: u.id,
      force: on.convert ? 'transcode' : undefined,
      wishes: {
        audioLang: prefs.audioLang,
        subtitles: prefs.subtitles,
        subLang: prefs.subLang || viewer(owner).prefs.lang || 'en',
      },
    })
    const sub = 'subtitles' in plan && plan.subtitle !== undefined ? plan.subtitles?.[plan.subtitle] : undefined
    // (a provider's film has its own only as far as it was read, a stretch at a time: its player can't ask that way)
    const subs = sub && it.local && !sub.burn ? { lang: sub.lang, label: sub.label } : undefined
    const lines = (ctx: Ctx, offset: number) =>
      s.vod.subs.serve(as(ctx, owner, on, offset ? { t: String(offset) } : {}), it, sub!.index)
    if (plan.type === 'direct') {
      return {
        file: 'film.mp4', type: 'video/mp4', whole: true, offset: 0, start: from, subs, converted: false,
        serve: (ctx, file) => file === 'subs.vtt' && subs ? lines(ctx, 0) : s.vod.serveFile(as(ctx, owner, on), it),
      }
    }
    const asked = new URLSearchParams(plan.type === 'stream' ? plan.url.split('?')[1] : 'mode=remux')
    const mode = asked.get('mode')!
    const at = from ? (await s.vod.seekPoint(it, from, mode))?.at ?? from : 0
    const query = { ...Object.fromEntries(asked), ...(at ? { t: String(at) } : {}) }
    const codec = 'media' in plan ? normVideo(plan.media?.video?.codec) : undefined
    return {
      file: 'index.m3u8',
      type: HLS + (mode === 'remux' && codec === 'hevc' ? '#fmp4' : ''),
      whole: false,
      offset: at,
      start: 0,
      subs,
      converted: mode === 'transcode',
      serve: (ctx, file, name) => name ? part(ctx, owner, name)
        : file === 'subs.vtt' && subs ? lines(ctx, at)
          : s.vod.serveHls(as(ctx, owner, on, query), {
            key: `vod:${it.kind}:${it.id}`, input: it.input, local: it.local, sourceId: it.sourceId, title: it.title,
            item: it, links: links(keyOf(ctx)),
          }),
    }
  }

  const recording = async (owner: Ctx, item: RemoteItem, on: CastFor): Promise<CastMedia> => {
    const rec = recordingOf(item.id)
    const it = recorded(s, rec)
    const had = s.userdata.recordingProgress(me(owner).id, rec)
    const from = on.at ?? (had && had.position > 10 && had.position < had.duration - 30 ? had.position : 0)
    const hevc = normVideo((await s.vod.looks.media(it))?.video?.codec) === 'hevc'
    const mode = await s.vod.plans.converted(it, caps(on.model), on.convert, '', on.device) ? 'transcode' : 'remux'
    const at = from ? (await s.vod.seekPoint(it, from, mode))?.at ?? from : 0
    return {
      file: 'index.m3u8',
      type: HLS + (mode === 'remux' && hevc ? '#fmp4' : ''),
      whole: false,
      offset: at,
      start: 0,
      converted: mode === 'transcode',
      serve: (ctx, _file, name) => name ? part(ctx, owner, name)
        : s.vod.serveHls(as(ctx, owner, on, { mode, ...(at ? { t: String(at) } : {}) }), {
          key: `rec:${it.id}`, input: it.input, local: true, sourceId: '', title: it.title, item: it, hevc,
          links: links(keyOf(ctx)),
        }),
    }
  }

  const catchup = async (owner: Ctx, item: RemoteItem, on: CastFor): Promise<CastMedia> => {
    const kept = s.queries.versions.withArchive(channelOf(item.id))
    const at = on.at ?? Math.max(0, ((item.from ?? item.start!) - item.start!) / 1000)
    const url = archiveUrl(kept, app.source(kept.sourceId), item.start! + at * 1000, item.stop!)
    const duration = (item.stop! - item.start!) / 1000 - at
    const it = archived(kept, url, duration)
    // (what is in it isn't known before it plays: the TV says so if it can't show it)
    const mode = await s.vod.plans.converted(it, caps(on.model), on.convert, '', on.device) ? 'transcode' : 'remux'
    return {
      file: 'index.m3u8', type: HLS, whole: false, offset: at, start: 0, converted: mode === 'transcode',
      serve: (ctx, _file, name) => name ? part(ctx, owner, name)
        : s.vod.serveHls(as(ctx, owner, on, { mode }), {
          key: `cu:${Buffer.from(url).toString('base64url')}`, input: url, local: false, sourceId: kept.sourceId,
          title: 'Catch-up', links: links(keyOf(ctx)),
        }),
    }
  }

  // ---------------------------------------------------------------- What comes next

  const step = async (ctx: Ctx, item: RemoteItem, by: 1 | -1): Promise<RemoteItem | undefined> => {
    if (item.kind === 'episode') {
      const all = s.queries.episodes(item.series!)
      const at = all.findIndex((e) => e.id === item.id)
      const next = at < 0 ? undefined : all[at + by]
      return next && { kind: 'episode', id: next.id, series: item.series }
    }
    if (item.kind !== 'live') return undefined
    const ch = channelOf(item.id)
    const same = s.joins.key(ch)
    // (the list it was picked from; without one, that of its group)
    for (const group of [item.group, s.queries.groupKeyOf(ch)]) {
      const list = group ? await s.queries.channelsFor(viewer(ctx), group) : []
      const at = list.findIndex((c) => c.id === ch.id || s.joins.key(c) === same)
      if (at < 0) continue
      const next = list[(at + by + list.length) % list.length]
      return next.id === ch.id ? undefined : { kind: 'live', id: next.id, group }
    }
    return undefined
  }

  s.casts.how = {
    title,
    ready: (owner, item, on) => {
      switch (item.kind) {
        case 'live': return live(owner, item, on)
        case 'recording': return recording(owner, item, on)
        case 'catchup': return catchup(owner, item, on)
        default: return film(owner, item as Film, on)
      }
    },
    end: (userId, device) => { endLane(s, userId, lane(device)) },
    step,
    // (nobody can be asked on a TV that only shows a picture: a question there is the end)
    after: async (ctx, item) => {
      const wish = s.userdata.prefs(me(ctx).id).afterEpisode
      return item.kind === 'episode' && (wish === 'next' || wish === 'check') ? step(ctx, item, 1) : undefined
    },
    picture: (ctx, image) => {
      const own = /^\/api\/(libimg|srvimg)\?(.*)$/.exec(image)
      const q = new URLSearchParams(own?.[2])
      const at = (k: string) => q.get(k) ?? ''
      if (own?.[1] === 'libimg') return s.images.sendLocal(ctx, s.library.beside.resolveImage(at('p'), at('s')))
      if (own) {
        s.servers.checkImage(at('i'), at('p'), at('s'))
        return s.images.sendFrom(ctx, `${at('i')}|${at('p')}`, () => s.servers.openImage(at('i'), at('p'), at('s')))
      }
      if (!/^https?:/i.test(image)) throw new HttpError(404, 'No picture')
      return s.images.serve({ ...ctx, query: new URLSearchParams({ u: image, w: '480' }) })
    },
    progress: (userId, item, name, position, duration) => {
      if (item.kind === 'live' || item.kind === 'catchup') return
      s.userdata.saveProgress(userId, { itemId: item.id, kind: item.kind, position, duration, updated: 0, title: name })
      s.userdata.progressChanged(userId)
    },
  }

  r.get('/api/cast/:key/part/:session/:file', (ctx) =>
    s.casts.serve(ctx, ctx.params.key, 'part', `${ctx.params.session}/${ctx.params.file}`), 'none')
  r.get('/api/cast/:key/:file', (ctx) => s.casts.serve(ctx, ctx.params.key, ctx.params.file), 'none')
  // (some of them ask first whether they may ask for a part of a file)
  r.add('OPTIONS', '/api/cast/:key/*', (ctx) => {
    ctx.res.writeHead(204, {
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD',
      'access-control-allow-headers': 'range', 'access-control-max-age': '3600',
    })
    ctx.res.end()
  }, 'none')
}

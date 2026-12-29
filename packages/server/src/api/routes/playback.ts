// Playing things: what Play answers with (the plan), what a player says went wrong, and the files and streams of films,
// episodes and what is passed on from a provider.

import { noteWords, readNote } from '../../data/playLog'
import { randomBytes } from 'node:crypto'
import type { ClientCaps, PlayPlan } from '@broadcastr/core/play'
import { HttpError } from '../../http/router'
import { Players } from '../../stream/players'
import type { VodKind } from '../../stream/vodItem'
import { archiveUrl, kindOf } from '../../stream/urls'
import { shaped } from '../../http/shape'
import type { Api } from './context'
import { endLane, liveHls } from './hls'
import { archived, recorded, vodItem } from './items'

const DEFAULT_CAPS: ClientCaps = { video: ['h264'], audio: ['aac', 'mp3'], containers: ['mp4'], mse: true, ts: true }

/** How many problems each person's players have told of in the current minute */
const problemsTold = new Map<string, { minute: number, n: number }>()

export function playbackRoutes (api: Api) {
  const { r, app, s, me, viewer, client, checkParental } = api
  const players = new Players(s.tuners)
  r.post('/api/play', async (ctx) => {
    const b = await ctx.body<{
      kind: 'live' | 'movie' | 'episode' | 'catchup' | 'recording'
      id: string
      caps?: ClientCaps
      quality?: string
      audio?: number
      /** Subtitles that are pictures, to draw into the picture: their place in the plan's list */
      burn?: number
      force?: 'direct' | 'remux' | 'transcode'
      start?: number
      stop?: number
      from?: number
      /** Catch-up: the version of the channel to play it from, when the player chose one */
      via?: string
      replaces?: { tuner: string, viewer: string }
      auto?: boolean
      lane?: string
      turn?: number
    }>()
    shaped(b, {
      kind: 'text', id: 'text', caps: 'thing?', quality: 'text?', force: 'text?', start: 'number?', stop: 'number?',
      from: 'number?', replaces: 'thing?', lane: 'text?',
    })
    if (b.caps) shaped(b.caps, { video: 'texts?', audio: 'texts?', containers: 'texts?' })
    if (b.kind === 'catchup') shaped(b, { start: 'number', stop: 'number' })
    const u = me(ctx)
    // Switching channels: let go of the one this player was on first (on a one-connection account it's needed)
    const who = `${u.id}|${String(b.lane || randomBytes(6).toString('hex')).slice(0, 40)}`
    const wish = players.wants(who, Number(b.turn) || Date.now(), b.kind === 'live' ? b.id : undefined)
    ctx.res.on('close', () => { if (!ctx.res.writableFinished) players.gone(who, wish) })
    if (b.replaces) s.tuners.leave(b.replaces.tuner, b.replaces.viewer, b.kind === 'live' ? b.id : undefined)
    // Whatever this player was streaming before ends now (it may need the provider connection)
    if (b.lane) endLane(s, u.id, b.lane)
    if (b.id && app.isBlocked(u.id, b.id, ctx.device)) {
      if (b.auto) throw new HttpError(403, 'An admin stopped this. Press play to start it again.', 'stopped')
      app.unblock(u.id, b.id, ctx.device)
    }
    // (what a player doesn't say of itself is as for the plainest one)
    const caps = b.caps ? {
      ...b.caps,
      video: b.caps.video ?? DEFAULT_CAPS.video,
      audio: b.caps.audio ?? DEFAULT_CAPS.audio,
      containers: b.caps.containers ?? DEFAULT_CAPS.containers,
    } : DEFAULT_CAPS
    const prefs = s.userdata.prefs(u.id)
    checkParental(ctx, b.kind, b.id)
    // Whoever keeps in step with this device is about to follow it: what they hold elsewhere is not in its way
    s.tuners.goAlong(s.remotes.following(ctx.device), b.kind === 'live' ? b.id : undefined)
    let plan: PlayPlan
    if (b.kind !== 'movie' && b.kind !== 'episode') s.vod.watching.goAlong(s.remotes.following(ctx.device))
    if (b.kind === 'live') {
      const ch = s.queries.channel(b.id)
      if (!ch) throw new HttpError(404, 'That channel is no longer available.')
      const quality = b.quality ?? prefs.streamQuality
      const profile = quality && quality !== 'original' ? quality : 'original'
      const t = await s.tuners.open(ch, profile, { label: `${u.name}: ${ch.name}`, signal: wish.signal })
        .catch((e) => { wish.check(); throw e })
      wish.check()
      if (caps.hls) {
        // iPhone: the tuner's stream as HLS (Safari plays it natively)
        const sess = liveHls(api, ctx, ch, t, profile, b.lane)
        plan = {
          type: 'hls',
          url: `/api/hls/${sess.id}/index.m3u8?st=${app.auth.streamToken(u.id)}`,
          live: true,
          tuner: t.id,
        }
      } else {
        const v = randomBytes(6).toString('hex')
        t.addViewer(v, { userId: u.id, userName: u.name, client: client(ctx), device: ctx.device })
        wish.got(t.id, v)
        plan = {
          type: 'tuner',
          tuner: t.statusInfo(),
          viewer: v,
          streamUrl: `/api/live/${encodeURIComponent(ch.id)}?st=${app.auth.streamToken(u.id)}`,
          stills: `/api/tuners/${t.id}/still`,
        }
      }
    } else if (b.kind === 'movie' || b.kind === 'episode') {
      const it = s.vod.item(b.kind, b.id)
      s.vod.watching.goAlong(s.remotes.following(ctx.device), it)
      const prog = s.userdata.progress(u.id, b.id)
      const resume = prog && prog.position > 10 && prog.position < prog.duration - 30 ? prog.position : undefined
      plan = await s.vod.plans.of(it, caps, {
        quality: b.quality ?? prefs.streamQuality,
        audio: b.audio,
        burn: typeof b.burn === 'number' && b.burn >= 0 ? b.burn : undefined,
        gone: wish.signal,
        device: ctx.device,
        user: u.id,
        // (subtitles are in the preferred language unless another was chosen for them)
        wishes: {
          audioLang: prefs.audioLang,
          subtitles: prefs.subtitles,
          subLang: prefs.subLang || viewer(ctx).prefs.lang || 'en',
        },
        force: b.force,
        resume,
      })
    } else if (b.kind === 'catchup') {
      const ch = s.queries.channel(b.id)
      if (!ch) throw new HttpError(404, 'That channel is no longer available.')
      // (the version that keeps it may be another provider's: it is that one's stream that is taken)
      const kept = s.queries.versions.withArchive(ch, typeof b.via === 'string' ? b.via : undefined)
      const url = archiveUrl(kept, app.source(kept.sourceId), b.from ?? b.start!, b.stop!)
      const stream = s.vod.proxy.url(url, kept.sourceId, true) + `&lane=${encodeURIComponent(b.lane ?? '')}`
      const hls = stream.replace('/api/proxy?', '/api/proxy/hls/index.m3u8?')
      const converted = b.force !== 'transcode' ? undefined : await s.vod.plans.converted(
        archived(kept, url, (b.stop! - b.start!) / 1000), caps, true,
        `${stream.replace('/api/proxy?', '/api/proxy/converted?')}&ch=${encodeURIComponent(kept.id)}&mode=transcode`,
        ctx.device ?? u.id
      )
      plan = converted ? (caps.hls ? { type: 'hls', url: hls + '&mode=transcode' } : converted)
        : kindOf(url) === 'hls' ? { type: 'hls', url: s.vod.proxy.url(url, kept.sourceId) }
          : caps.hls ? { type: 'hls', url: hls }
            : { type: 'ts', url: stream }
    } else {
      const rec = s.recorder.get(b.id)
      if (!rec) throw new HttpError(404, 'Recording not found')
      const inProgress = s.recorder.isActive(rec.id)
      const it = recorded(s, rec)
      const { duration = 0 } = it
      const hls = `/api/recordings/${rec.id}/hls/index.m3u8`
      const stills = `/api/recordings/${rec.id}/still`
      const converted = await s.vod.plans.converted(
        it, caps, b.force === 'transcode',
        `${caps.hls ? hls : `/api/recordings/${rec.id}/stream`}?mode=transcode`,
        ctx.device ?? u.id
      )
      plan = converted ? { ...converted, inProgress, stills } as PlayPlan : caps.hls
        ? {
          type: 'stream',
          url: `${hls}?mode=remux`,
          offset: 0,
          duration,
          mode: 'remux',
          reason: '',
          hls: true,
          inProgress,
        }
        : {
          type: 'recording',
          url: `/api/recordings/${rec.id}/file`,
          size: s.recorder.size(rec),
          duration,
          inProgress,
          started: rec.started,
          stills,
        }
    }
    return ctx.json(plan)
  })

  /** The page of a film or episode is open: what is in its file is found out already, so Play needn't wait for it */
  r.post('/api/play/ahead', async (ctx) => {
    const page = new AbortController()
    ctx.res.on('close', () => page.abort())
    const { kind, id } = await ctx.body<{ kind?: string, id?: string }>()
    if ((kind !== 'movie' && kind !== 'episode') || typeof id !== 'string') throw new HttpError(400, 'Look into what?')
    checkParental(ctx, kind, id)
    return ctx.json({ ready: await s.vod.looks.lookAhead(s.vod.item(kind, id), page.signal) })
  })

  const text = (x: unknown, n: number) =>
    String(x ?? '').replace(/https?:\/\/\S+/g, '<address>').replace(/[\x00-\x1f]+/g, ' ').slice(0, n)
  const titleOf = (kind: string | undefined, id: string) => {
    try {
      return kind === 'live' || kind === 'catchup' ? s.queries.channel(id)?.name ?? ''
        : kind === 'recording' ? s.recorder.get(id)?.title ?? ''
        : s.vod.item(kind as VodKind, id).title
    } catch { return '' /* gone meanwhile */ }
  }

  /** A player saying how what it played went (web/src/player/diary.ts): for the log, and for counting */
  r.post('/api/play/diary', async (ctx) => {
    const b = await ctx.body<Record<string, unknown>>()
    const note = readNote(b, text)
    if (!note) throw new HttpError(400, 'What was played?')
    // (somebody who runs through the channels, or a page gone wrong, must not fill the log)
    const minute = Math.floor(Date.now() / 60_000)
    const key = `diary ${ctx.device}`
    const n = problemsTold.get(key)?.minute === minute ? problemsTold.get(key)!.n + 1 : 1
    problemsTold.set(key, { minute, n })
    if (n > 40) return ctx.json({ ok: false })
    s.playLog.add({ ...note, device: ctx.device })
    const words = noteWords(note)
    if (words) {
      const on = (ctx.device && s.devices.brief(ctx.device)?.name) || 'a device'
      const bad = note.what === 'stuck' || !!note.error || (note.what === 'ended' && note.start === undefined)
      app.log(bad ? 'warn' : 'info', `played on ${on}: ${titleOf(note.kind, text(b.id, 200)) || 'something'}: ${words}`)
    }
    return ctx.json({ ok: true })
  })

  /**
   * A player saying what went wrong where it is. It deals with it itself; this is for the log (the
   * server can't see a TV stand still), and it answers with what the server knows about the cause.
   */
  r.post('/api/play/problem', async (ctx) => {
    const b = await ctx.body<{
      what?: string
      detail?: string
      kind?: string
      id?: string
      at?: number
      how?: string
    }>()
    const u = me(ctx)
    const id = String(b.id ?? '')
    const title = b.kind === 'page' ? 'the app' : titleOf(b.kind, id)
    s.devices.problem(ctx.device, title, `${text(b.what, 60)}${b.detail ? ': ' + text(b.detail, 100) : ''}`)
    // (a player in a bad way must not fill the log)
    const minute = Math.floor(Date.now() / 60_000)
    const told = problemsTold.get(u.id)
    const n = told?.minute === minute ? told.n + 1 : 1
    problemsTold.set(u.id, { minute, n })
    if (n <= 20) {
      app.log(
        'warn',
        `player (${u.name}, ${client(ctx)}): ${title || 'something'} ${text(b.what, 60)}${b.detail ? ': ' + text(b.detail, 200) : ''} [${text(b.kind, 12)}${b.how ? ', ' + text(b.how, 20) : ''}, at ${Math.round(Number(b.at) || 0)} s]`
      )
    }
    if (b.kind === 'movie' || b.kind === 'episode') s.vod.looks.doubt(id)
    return ctx.json(s.vod.problem(u.id, id) ?? {})
  })

  r.get('/api/vod/:kind/:id/file', (ctx) => s.vod.serveFile(ctx, vodItem(api, ctx)))
  r.get('/api/vod/:kind/:id/stream', (ctx) => s.vod.serveStream(ctx, vodItem(api, ctx)))
  r.get('/api/vod/:kind/:id/skips', async (ctx) => ctx.json(await s.vod.skips(vodItem(api, ctx))))
  // Where a stream asked for at `t` will really start (copied video starts on a keyframe)
  r.get('/api/vod/:kind/:id/seekpoint', async (ctx) => {
    const t = Math.max(0, Number(ctx.query.get('t')) || 0)
    const mode = ctx.query.get('mode') === 'transcode' ? 'transcode' : 'remux'
    const sp = await s.vod.seekPoint(vodItem(api, ctx), t, mode)
    return ctx.json({ t: sp ? sp.at : t })
  })
  r.get('/api/vod/:kind/:id/subs/:n', (ctx) => s.vod.subs.serve(ctx, vodItem(api, ctx), parseInt(ctx.params.n, 10)))
  r.get('/api/vod/:kind/:id/media', async (ctx) => ctx.json(await s.vod.looks.media(vodItem(api, ctx)) ?? null))
  r.get('/api/proxy', (ctx) => s.vod.proxy.serve(ctx))
}

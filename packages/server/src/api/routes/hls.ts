// What plays by a playlist: iPhones and iPads (stream/hls.ts makes the segments), and a recording or a programme from
// the archive that is converted on the way.

import { randomBytes } from 'node:crypto'
import { HttpError, canWrite, type Ctx } from '../../http/router'
import type { Tuners } from '../../stream/tuners'
import { BehindError } from '../../stream/tuner'
import { hlsOutput } from '../../stream/hls'
import { spawnFfmpeg } from '../../stream/ffmpeg'
import { isCast } from '../../cast/casts'
import { audioAacArgs } from '../../stream/encode'
import { normVideo } from '../../stream/vodInfo'
import type { Api, Services } from './context'
import { archived, recordingOf, vodItem } from './items'

export function hlsRoutes (api: Api) {
  const { r, app, s, me } = api
  r.get('/api/vod/:kind/:id/hls/index.m3u8', async (ctx) => {
    const it = vodItem(api, ctx)
    return s.vod.serveHls(ctx, {
      key: `vod:${it.kind}:${it.id}`,
      input: it.input,
      local: it.local,
      sourceId: it.sourceId,
      title: it.title,
      item: it,
    })
  })
  r.get('/api/recordings/:id/hls/index.m3u8', async (ctx) => {
    const it = recordingOf(api, ctx)
    const codec = (await s.vod.looks.media(it))?.video?.codec
    return s.vod.serveHls(ctx, {
      key: `rec:${it.id}`,
      input: it.input,
      local: true,
      sourceId: '',
      title: it.title,
      item: it,
      hevc: normVideo(codec) === 'hevc',
    })
  })
  // For players that can't show its picture as it is: converted on the way
  r.get('/api/recordings/:id/stream', (ctx) => s.vod.serveStream(ctx, recordingOf(api, ctx)))
  /** The provider's address of a programme from its archive, if it is one this server handed out */
  const archiveOf = (ctx: Ctx) => {
    const u = ctx.query.get('u') ?? ''
    const src = ctx.query.get('src') ?? ''
    if (!app.auth.verify(`${u}|${src}|1`, ctx.query.get('s') ?? '')) throw new HttpError(403, 'Bad signature')
    return { u, src, input: Buffer.from(u, 'base64url').toString() }
  }
  r.get('/api/proxy/hls/index.m3u8', (ctx) => {
    const { u, src, input } = archiveOf(ctx)
    return s.vod.serveHls(ctx, { key: `cu:${u}`, input, local: false, sourceId: src, title: 'Catch-up' })
  })
  r.get('/api/proxy/converted', (ctx) => {
    const { src, input } = archiveOf(ctx)
    const ch = s.queries.channel(ctx.query.get('ch') ?? '')
    if (!ch || ch.sourceId !== src) throw new HttpError(404, 'That channel is no longer available.')
    return s.vod.serveStream(ctx, archived(ch, input))
  })
  r.get('/api/hls/:sid/index.m3u8', (ctx) => {
    const sess = s.hls.get(ctx.params.sid)
    if (!sess || sess.userId !== me(ctx).id) {
      throw new HttpError(404, 'This stream has ended. Press play to start it again.')
    }
    return s.hls.servePlaylist(ctx, sess, app.auth.streamToken(me(ctx).id))
  })
  r.get('/api/hls/:sid/:file',(ctx) => s.hls.serveSegment(ctx, ctx.params.sid, ctx.params.file, me(ctx).id))
  // The player stopped or is closing: free its stream (and the provider connection) straight away
  r.post('/api/hls/stop', async (ctx) => {
    const b = await ctx.body<{ lane?: string }>().catch(() => ({} as { lane?: string }))
    const lane = b.lane || ctx.query.get('lane') || ''
    return ctx.json({ ended: lane ? endLane(s, me(ctx).id, lane) : 0 })
  })
}

/** Ends what a player streams that is its alone: HLS for an iPhone, catch-up, a provider's film */
export function endLane (s: Services, userId: string, lane: string) {
  return s.hls.endLane(userId, lane) + s.vod.proxy.endLane(userId, lane) + s.vod.films.end(userId, lane)
}

/** A live channel as HLS: the shared tuner's bytes piped through ffmpeg (picture copied, sound to AAC) */
export function liveHls (
  { s, me, client }: Api,
  ctx: Ctx,
  ch: { id: string, name: string },
  t: Awaited<ReturnType<Tuners['open']>>,
  profile: string,
  lane?: string
) {
  const u = me(ctx)
  const key = `live:${ch.id}:${profile}|lane=${u.id}:${lane || randomBytes(4).toString('hex')}`
  const have = s.hls.find(key)
  if (have) return have
  const v = 'hls-' + randomBytes(4).toString('hex')
  t.streamOpened(v, { userId: u.id, userName: u.name, client: client(ctx), device: ctx.device })
  const ctrl = new AbortController()
  const letGo = () => {
    ctrl.abort()
    t.streamClosed(v)
    t.removeViewer(v) /* one connection = one viewer: gone now */
  }
  const start = (dir: string) => {
    // Start a good few seconds back, on a keyframe (already buffered, so ffmpeg turns it into
    // segments at once): the iPhone begins with several seconds in hand instead of living on the edge
    // (never from before the last change of what is inside: ffmpeg is only handed what comes before one, which
    // was all there already, so it was over at once and the phone found nothing, again and again for 12 s)
    const changed = t.discontinuities[t.discontinuities.length - 1] ?? 0
    const from = t.total > 0 ? Math.max(t.start, changed, t.keyframeBefore(t.offsetAt(Date.now() - 12_000))) : 0
    // (which picture that is, by the stream's own clock: the playlist's dates go by it)
    let first: number | undefined
    const hevc = /hevc|h265/.test(t.mediaSummary().videoCodec ?? '')
    const proc = spawnFfmpeg([
      // Study the input briefly (it's MPEG-TS from our own buffer): a quicker start
      '-fflags', '+genpts', '-probesize', '1000000', '-analyzeduration', '500000', '-f', 'mpegts', '-i', 'pipe:0',
      '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'copy', ...audioAacArgs('160k'), '-sn', '-dn',
      ...hlsOutput(dir, { live: true, hevc }),
    ], { label: `${u.name}: ${ch.name} (${isCast(ctx.device ?? '') ? 'cast' : 'iPhone'})`, kind: 'remux' }, true)
    proc.stdin!.on('error', () => undefined)
    void (async () => {
      let offset = from
      while (!ctrl.signal.aborted) {
        try {
          // (another codec, or the sound gone: ffmpeg was told something else. This ends, and the phone asks anew)
          for await (const chunk of t.readFrom(offset, ctrl.signal, { stopAtDiscontinuity: true })) {
            offset += chunk.length
            if (!proc.stdin!.write(chunk)) await canWrite(proc.stdin!, ctrl.signal)
            if (ctrl.signal.aborted) break
          }
          break
        } catch (e) { if (e instanceof BehindError) offset = e.behind; else break }
      }
      try { proc.stdin!.end() } catch { /* ignore */ }
    })()
    return { proc, stop: letGo, why: () => t.error, clock: () => (first ??= t.videoPtsAt(from)) }
  }
  // ffmpeg missing, disk full: the session never starts, so nothing would call its stop
  try { return s.hls.open(key, u.id, true, start) } catch (e) { letGo(); throw e }
}

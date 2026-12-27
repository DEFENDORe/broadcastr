// A channel that is open: how it is doing (polled, which keeps the viewer counted), its data from an offset or a
// piece of it, and the plain stream for other players.

import { randomBytes } from 'node:crypto'
import { HttpError, drained, type Ctx } from '../../http/router'
import { BehindError } from '../../stream/tuner'
import { streamLive } from '../../stream/live'
import type { Api } from './context'

/** The one a request names; if it is gone, why: each of the reasons means something else to the player */
export const tunerOf = ({ app, s }: Api, ctx: Ctx) => {
  const t = s.tuners.get(ctx.params.id)
  if (!t) {
    const by = s.tuners.stoppedBy.get(ctx.params.id)
    if (by) throw new HttpError(410, `${by} stopped this channel.`, 'stopped')
    if (s.tuners.gaveWay.has(ctx.params.id)) {
      throw new HttpError(410, 'The device this one keeps in step with has gone to something else.', 'gave_way')
    }
    const f = s.tuners.failed.get(ctx.params.id)
    if (f) {
      throw Object.assign(
        new HttpError(410, f.error, f.code ?? 'tuner_failed'),
        f.code === 'connection_limit' ? { busy: app.limiter.busyChannels(ctx.query.get('src') ?? '') } : {}
      )
    }
    throw new HttpError(410, 'This stream has ended.', 'tuner_gone')
  }
  return t
}

export function tunerRoutes (api: Api) {
  const { r, app, s, me, checkParental } = api
  r.get('/api/tuners/:id', (ctx) => {
    const t = tunerOf(api, ctx)
    const v = ctx.query.get('v')
    if (v) t.polled(v, { userId: me(ctx).id, userName: me(ctx).name, device: ctx.device })
    const rec = s.recorder.activeFor(t.channel.id)
    return ctx.json({
      ...t.statusInfo(Number(ctx.query.get('since')) || 0),
      recordings: rec.map((x) => ({
        id: x.id,
        title: x.title,
        started: x.started,
        until: (x as { until: number }).until,
      })),
    })
  })
  r.get('/api/tuners/:id/stream', async (ctx) => {
    // Ends where what is inside changes (tuner.discontinuities): the player has to start afresh there,
    // and must not be handed what comes after before it knows. It asks again from that offset.
    const t = tunerOf(api, ctx)
    const v = ctx.query.get('v') || 'anon-' + randomBytes(4).toString('hex')
    const off = ctx.query.get('offset')
    // An explicit offset is kept exactly (readers continue byte for byte); live starts on a packet boundary
    const offset = off === null ? t.liveOffset() : Math.max(t.start, Number(off))
    ctx.res.writeHead(200, {
      'content-type': 'video/mp2t',
      'cache-control': 'no-store',
      'x-start-offset': String(offset),
      'x-fresh-start': t.discontinuities.includes(offset) ? '1' : '0',
      'access-control-expose-headers': 'x-start-offset, x-fresh-start',
    })
    // (a channel only just opened has nothing yet: whoever asked, and any proxy between, hears that it is on its way)
    if (t.total <= offset) ctx.res.flushHeaders()
    const ctrl = new AbortController()
    ctx.res.on('close', () => ctrl.abort())
    t.streamOpened(v, { userId: me(ctx).id, userName: me(ctx).name, device: ctx.device })
    try {
      for await (const chunk of t.readFrom(offset, ctrl.signal, { chunk: 128 * 1024, stopAtDiscontinuity: true })) {
        if (!ctx.res.write(chunk)) await drained(ctx.res)
        if (ctrl.signal.aborted) break
      }
    } catch (e) {
      if (!(e instanceof BehindError) && (e as Error).name !== 'AbortError') {
        app.log('warn', 'tuner stream: ' + (e as Error).message)
      }
    } finally {
      t.streamLeft(v)
      if (!ctx.res.writableEnded) ctx.res.end()
    }
  })
  r.get('/api/tuners/:id/range', (ctx) => {
    const t = tunerOf(api, ctx)
    const offset = Number(ctx.query.get('offset')) || 0
    const len = Math.min(16 * 1024 * 1024, Number(ctx.query.get('length')) || 256 * 1024)
    const { data, start } = t.buffer.read(offset, len)
    ctx.res.writeHead(200, {
      'content-type': 'video/mp2t',
      'cache-control': 'no-store',
      'x-buffer-start': String(start),
      'content-length': data?.length ?? 0,
      'access-control-expose-headers': 'x-buffer-start',
    })
    ctx.res.end(data ?? undefined)
  })
  // The closed captions of a channel, around where this viewer is (`at`: the moment it watches, ms): asked for
  // every second or so while somebody has them on. `none`: its picture carries none that can be read.
  r.get('/api/tuners/:id/captions', (ctx) => {
    const t = tunerOf(api, ctx)
    const at = Number(ctx.query.get('at'))
    const key = `${me(ctx).id}:${(ctx.query.get('v') ?? '').slice(0, 80)}`
    const events = Number.isFinite(at) ? t.captions(key, at) : []
    return ctx.json(events ? { events } : { events: [], none: true })
  })
  r.del('/api/tuners/:id/viewers/:v', (ctx) => {
    s.tuners.get(ctx.params.id)?.removeViewer(ctx.params.v)
    return ctx.json({ ok: true })
  })

  /** Plain live stream for other players (VLC, Kodi…): /api/live/<channel>?st=<stream token> */
  r.get('/api/live/:channelId', async (ctx) => {
    const ch = s.queries.channel(ctx.params.channelId.replace(/\.ts$/, ''))
    if (!ch) throw new HttpError(404, 'No such channel')
    checkParental(ctx, 'live', ch.id)
    if (app.isBlocked(me(ctx).id, ch.id, ctx.device)) {
      throw new HttpError(403, 'An admin stopped this channel. Try again in a minute.', 'stopped')
    }
    const u = me(ctx)
    const open = (signal: AbortSignal) =>
      s.tuners.open(ch, ctx.query.get('q') || 'original', { label: `${u.name}: ${ch.name} (external player)`, signal })
    await streamLive(ctx.res, open, { userId: u.id, userName: u.name, client: 'external player', device: ctx.device })
  })
}

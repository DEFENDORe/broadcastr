// The picture at a moment (seconds) of what plays, for looking for a place in it (stream/stills.ts makes them).

import { HttpError, type Ctx } from '../../http/router'
import { pieceAt, recordingAt } from '../../stream/stills'
import type { Api } from './context'
import { vodItem } from './items'
import { tunerOf } from './tuners'

export function stillRoutes (api: Api) {
  const { r, s, checkParental } = api
  const moment = (ctx: Ctx) => {
    const t = Number(ctx.query.get('t'))
    if (!Number.isFinite(t) || t < 0) throw new HttpError(400, 'Which moment?')
    return Math.round(t)
  }
  const still = async (ctx: Ctx, make: (signal: AbortSignal) => Promise<Buffer | null>) => {
    const ctrl = new AbortController()
    ctx.res.on('close', () => ctrl.abort())
    const picture = await make(ctrl.signal)
    if (ctx.res.destroyed) return
    if (!picture) throw new HttpError(404, 'There is no picture of this moment.')
    ctx.res.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': picture.length,
      'cache-control': 'private, max-age=86400',
    })
    ctx.res.end(picture)
  }
  r.get('/api/tuners/:id/still', (ctx) => {
    const t = tunerOf(api, ctx)
    const at = moment(ctx)
    return still(ctx, (signal) =>
      s.vod.stills.get(
        `${t.id}|${at}`,
        () => pieceAt(t.offsetAt(at * 1000), t.start, (from, length) => t.buffer.read(from, length).data),
        signal
      ))
  })
  r.get('/api/vod/:kind/:id/still', (ctx) => {
    const it = vodItem(api, ctx)
    const at = moment(ctx)
    return still(ctx, (signal) => s.vod.still(it, at, signal))
  })
  r.get('/api/recordings/:id/still', (ctx) => {
    const rec = s.recorder.get(ctx.params.id)
    if (!rec) throw new HttpError(404, 'Recording not found')
    checkParental(ctx, 'recording', rec.id)
    const at = moment(ctx)
    const long = rec.duration ?? ((rec.ended ?? Date.now()) - rec.started) / 1000
    // (one still being written: the same moment stays the same picture)
    return still(ctx, (signal) =>
      s.vod.stills.get(`${rec.id}|${at}`, () => recordingAt(s.recorder.path(rec), at / Math.max(1, long)), signal))
  })
}

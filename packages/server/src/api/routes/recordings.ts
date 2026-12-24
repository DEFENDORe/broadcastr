// Recordings, scheduled recordings and reminders, record-series rules.

import type { Channel, SeriesRule } from '@broadcastr/core/types'
import { HttpError } from '../../http/router'
import { scheduleId } from '../../record/clashes'
import { LONGEST, minutesAsked } from '../../record/recorder'
import { isOn } from '../../record/scheduler'
import { sendFile } from '../../stream/send'
import type { Api } from './context'

export function recordingRoutes ({ r, app, s, me, theirOwn, checkParental }: Api) {
  r.get('/api/recordings', (ctx) =>
    ctx.json(s.recorder.list().map((x) => ({
      ...x,
      active: s.recorder.isActive(x.id),
      size: x.status === 'recording' ? s.recorder.size(x) : x.bytes,
    }))))
  r.get('/api/recordings/:id/file', (ctx) => {
    const rec = s.recorder.get(ctx.params.id)
    if (!rec) throw new HttpError(404, 'Recording not found')
    checkParental(ctx, 'recording', rec.id)
    if (ctx.query.get('download')) {
      ctx.res.setHeader('content-disposition', `attachment; filename="${rec.title.replace(/[^\w .()-]+/g, '_')}.ts"`)
    }
    // For a player that is at the end of one still being made: is there more to come, and how long is it by now?
    const growing = s.recorder.isActive(rec.id)
    ctx.res.setHeader('x-growing', growing ? '1' : '0')
    ctx.res.setHeader('x-duration', rec.duration ?? ((rec.ended ?? Date.now()) - rec.started) / 1000)
    return sendFile(ctx, s.recorder.path(rec), 'video/mp2t')
  })
  r.patch('/api/recordings/:id', async (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'rename this')
    s.recorder.rename(ctx.params.id, (await ctx.body<{ title: string }>()).title)
    return ctx.json({ ok: true })
  })
  r.del('/api/recordings/:id', (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'delete this')
    s.recorder.delete(ctx.params.id); return ctx.json({ ok: true })
  })
  r.post('/api/recordings/start', async (ctx) => {
    const b = await ctx.body<{ channelId: string, fromProgrammeStart?: boolean, minutes?: number, from?: number }>()
    const minutes = minutesAsked(b.minutes)
    const ch = s.queries.channel(b.channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    checkParental(ctx, 'live', ch.id)
    const now = Date.now()
    const cur = ch.epgKey ? s.queries.current(ch.epgKey, now) : undefined
    const pad = app.settings.recordPaddingMinutes * 60_000
    const until = minutes ? now + minutes * 60_000 : cur ? Math.min(cur.stop, now + LONGEST) + pad : now + 60 * 60_000
    const from = b.from ?? (b.fromProgrammeStart && cur ? cur.start - pad : undefined)
    const rec = await s.recorder.start(ch, {
      title: cur ? cur.title : ch.name,
      sub: cur?.sub ?? cur?.ep,
      desc: cur?.desc,
      until,
      from,
      userId: me(ctx).id,
      // (so many minutes is an end somebody chose)
      firm: !!minutes,
      programmeStart: cur?.start,
      programmeStop: cur?.stop,
    })
    return ctx.json({ ...rec, until })
  })
  r.post('/api/recordings/:id/stop', (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'stop this')
    s.recorder.stop(ctx.params.id, true)
    return ctx.json({ ok: true })
  })
  r.post('/api/recordings/:id/extend', async (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'change this')
    const { minutes } = await ctx.body<{ minutes: number }>()
    return ctx.json({ until: s.recorder.extend(ctx.params.id, minutesAsked(minutes) ?? 15) })
  })

  r.get('/api/schedules', (ctx) => ctx.json(s.scheduler.forUser(me(ctx).id)))
  r.post('/api/schedules/toggle', async (ctx) => {
    const b = await ctx.body<{
      kind: 'remind' | 'record'
      channelId: string
      start: number
      stop: number
      title: string
      sub?: string
      on?: boolean
    }>()
    // What is booked is kept, and looked up in every guide that is read from then on: nothing goes in as it came.
    // (A title that was a number kept every booking from following its programme, and a kind that was neither of
    // the two was recorded without the lock on its channel being looked at.)
    const { start, stop } = b
    if (!Number.isFinite(start) || !Number.isFinite(stop) || start >= stop) {
      throw new HttpError(400, 'That programme has no proper start and end time, so nothing was set.')
    }
    const kind = b.kind === 'record' ? 'record' : 'remind'
    const p = { title: String(b.title ?? ''), sub: typeof b.sub === 'string' ? b.sub : undefined, start, stop }
    const id = String(b.channelId ?? '')
    const ch = s.queries.channel(id) ?? ({ id, name: '', sourceId: '', group: '' } as Channel)
    if (!ch.sourceId) throw new HttpError(404, 'No such channel')
    if (kind === 'record') {
      // (a recording is for everybody, so it may be somebody else's booking that would be taken off here)
      const had = s.scheduler.get(scheduleId(ch.id, start, 'record'))
      if (b.on !== true && isOn(had)) theirOwn(ctx, had?.userId, 'take this off')
      else checkParental(ctx, 'live', ch.id)
    }
    return ctx.json(s.scheduler.toggle(me(ctx).id, kind, ch, p, b.on === true))
  })
  r.del('/api/schedules/:id', (ctx) => {
    const sc = s.scheduler.get(ctx.params.id)
    if (sc?.kind === 'remind' && sc.userId !== me(ctx).id) throw new HttpError(403, 'Not your reminder')
    if (sc?.kind === 'record') theirOwn(ctx, sc.userId, 'take this off')
    // (`showing`: it only makes way for another recording, and may be recorded when it is on again)
    s.scheduler.takeOff(ctx.params.id, ctx.query.get('showing') === '1'); return ctx.json({ ok: true })
  })
  r.post('/api/schedules/:id/swap', (ctx) => {
    const sc = s.scheduler.get(ctx.params.id)
    theirOwn(ctx, sc?.userId, 'change this')
    if (sc?.kind === 'remind') checkParental(ctx, 'live', sc.channelId)
    return ctx.json(s.scheduler.swap(me(ctx).id, ctx.params.id))
  })
  // What recording this would run into: other recordings at that time, or (`now`) what is being watched
  r.post('/api/schedules/check', async (ctx) => {
    const b = await ctx.body<{
      channelId: string
      start: number
      stop: number
      title: string
      sub?: string
      now?: boolean
    }>()
    const ch = s.queries.channel(b.channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    return ctx.json(s.scheduler.check(
      ch,
      { title: String(b.title), sub: b.sub, start: Number(b.start), stop: Number(b.stop) },
      !!b.now
    ))
  })
  // The answer of someone whose stream a recording is about to need
  r.post('/api/schedules/:id/answer', async (ctx) => {
    const { record } = await ctx.body<{ record: boolean }>()
    return ctx.json(s.scheduler.answer(ctx.params.id, !!record, me(ctx)))
  })
  r.post('/api/schedules/clear', (ctx) => { s.scheduler.clearFinished(me(ctx).id); return ctx.json({ ok: true }) })

  r.get('/api/rules', (ctx) => ctx.json(s.scheduler.rules.list()))
  r.post('/api/rules', async (ctx) => {
    const b = await ctx.body<Partial<SeriesRule> & { title: string }>()
    if (b.id) theirOwn(ctx, s.scheduler.rules.get(b.id)?.userId, 'change this')
    if (b.channelId) checkParental(ctx, 'live', b.channelId)
    return ctx.json(s.scheduler.rules.save({ ...b, userId: undefined }, me(ctx).id))
  })
  r.del('/api/rules/:id', (ctx) => {
    theirOwn(ctx, s.scheduler.rules.get(ctx.params.id)?.userId, 'delete this')
    s.scheduler.rules.remove(ctx.params.id); return ctx.json({ ok: true }) })
  r.post('/api/rules/preview', async (ctx) => {
    const b = await ctx.body<{ title: string, channelId?: string, newOnly?: boolean }>()
    return ctx.json(s.scheduler.rules.upcoming(
      { title: b.title, channelId: b.channelId, newOnly: !!b.newOnly },
      20
    ).map(({ p, channel }) => ({ ...p, channelId: channel.id, channelName: channel.name })))
  })
}

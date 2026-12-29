// Recordings, scheduled recordings and reminders, record-series rules.

import type { Channel, SeriesRule } from '@broadcastr/core/types'
import { fitFor } from '../../data/parental'
import { HttpError } from '../../http/router'
import { scheduleId } from '../../record/clashes'
import { LONGEST, fileName, minutesAsked } from '../../record/recorder'
import { aroundAsked } from '../../record/timeOfDay'
import { isOn } from '../../record/scheduler'
import { sendFile } from '../../stream/send'
import { shaped } from '../../http/shape'
import type { Api } from './context'

/** A name for a file that is downloaded: as it is, and in plain letters for a browser that knows no others */
const attachment = (name: string) => {
  // (half a letter, as a guide may cut a title, can't be written this way at all)
  const all = encodeURIComponent(name.replace(/\p{Surrogate}/gu, '_'))
    .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${name.replace(/[^\w .()-]+/g, '_')}"; filename*=UTF-8''${all}`
}

export function recordingRoutes ({ r, s, me, theirOwn, checkParental }: Api) {
  r.get('/api/recordings', (ctx) =>
    ctx.json(s.recorder.list().filter((x) =>
      // (as for playing one: by where its channel is now, else by where it was)
      fitFor(me(ctx), s.queries.channel(x.channelId) ?? x)).map((x) => ({
      ...x,
      active: s.recorder.isActive(x.id),
      size: x.status === 'recording' ? s.recorder.size(x) : x.bytes,
      progress: s.userdata.recordingProgress(me(ctx).id, x),
    }))))
  r.get('/api/recordings/:id/file', (ctx) => {
    const rec = s.recorder.get(ctx.params.id)
    if (!rec) throw new HttpError(404, 'Recording not found')
    checkParental(ctx, 'recording', rec.id)
    if (ctx.query.get('download')) {
      ctx.res.setHeader('content-disposition', attachment(fileName(rec.title, rec.started)))
    }
    // For a player that is at the end of one still being made: is there more to come, and how long is it by now?
    const growing = s.recorder.isActive(rec.id)
    ctx.res.setHeader('x-growing', growing ? '1' : '0')
    ctx.res.setHeader('x-duration', rec.duration ?? ((rec.ended ?? Date.now()) - rec.started) / 1000)
    return sendFile(ctx, s.recorder.path(rec), 'video/mp2t')
  })
  r.patch('/api/recordings/:id', async (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'rename this')
    const { title } = await ctx.body<{ title: unknown }>()
    const name = typeof title === 'string' ? title.trim().slice(0, 200) : ''
    if (!name) throw new HttpError(400, 'A recording needs a name.')
    s.recorder.rename(ctx.params.id, name)
    return ctx.json({ ok: true })
  })
  r.del('/api/recordings/:id', (ctx) => {
    theirOwn(ctx, s.recorder.get(ctx.params.id)?.userId, 'delete this')
    s.recorder.delete(ctx.params.id); return ctx.json({ ok: true })
  })
  r.post('/api/recordings/start', async (ctx) => {
    const b = await ctx.body<{ channelId: string, fromProgrammeStart?: boolean, minutes?: number, from?: number }>()
    shaped(b, { channelId: 'text' })
    const minutes = minutesAsked(b.minutes)
    const ch = s.queries.channel(b.channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    checkParental(ctx, 'live', ch.id)
    const now = Date.now()
    const cur = ch.epgKey ? s.queries.programmes.current(ch.epgKey, now) : undefined
    // From what is on the screen, if that is behind
    const from = typeof b.from === 'number' && b.from > 0 && b.from <= now ? b.from : undefined
    if (cur && !minutes) {
      return ctx.json(await s.scheduler.recordNow(me(ctx).id, ch, cur, b.fromProgrammeStart ? undefined : from ?? now))
    }
    const until = now + (minutes ?? 60) * 60_000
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

  r.get('/api/schedules', (ctx) => ctx.json(s.scheduler.forUser(me(ctx))))
  r.post('/api/schedules/toggle', async (ctx) => {
    const b = await ctx.body<{
      kind: 'remind' | 'record'
      channelId: string
      start: number
      stop: number
      title: string
      sub?: string
      on?: boolean
      byTime?: boolean
    }>()
    // What is booked is kept, and looked up in every guide that is read from then on: nothing goes in as it came.
    // (A title that was a number kept every booking from following its programme, and a kind that was neither of
    // the two was recorded without the lock on its channel being looked at.)
    const { start, stop } = b
    if (!Number.isFinite(start) || !Number.isFinite(stop) || start >= stop) {
      throw new HttpError(400, 'That programme has no proper start and end time, so nothing was set.')
    }
    const kind = b.kind === 'record' ? 'record' : 'remind'
    const byTime = kind === 'record' && b.byTime === true
    if (byTime && (stop <= Date.now() || stop - start > LONGEST)) {
      throw new HttpError(400, stop <= Date.now() ? 'That time has passed.' : 'A recording can be a day long at most.')
    }
    const p = {
      title: String(b.title ?? ''), sub: typeof b.sub === 'string' ? b.sub : undefined, start, stop, byTime,
    }
    const id = String(b.channelId ?? '')
    const ch = s.queries.channel(id) ?? ({ id, name: '', sourceId: '', group: '' } as Channel)
    if (!ch.sourceId || !fitFor(me(ctx), ch)) throw new HttpError(404, 'No such channel')
    if (kind === 'record') {
      // (a recording is for everybody, so it may be somebody else's booking that would be taken off here)
      const had = s.scheduler.get(scheduleId(ch.id, start, 'record'))
      if (b.on !== true && !byTime && isOn(had)) theirOwn(ctx, had?.userId, 'take this off')
      else checkParental(ctx, 'live', ch.id)
    }
    if (byTime && !p.title.trim()) p.title = ch.name
    return ctx.json(s.scheduler.toggle(me(ctx).id, kind, ch, p, byTime || b.on === true))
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
    shaped(b, { channelId: 'text', title: 'text', sub: 'text?', start: 'number', stop: 'number' })
    const ch = s.queries.channel(b.channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    return ctx.json(await s.scheduler.sharing.check(
      ch,
      { title: String(b.title), sub: b.sub, start: Number(b.start), stop: Number(b.stop) },
      !!b.now,
      me(ctx)
    ))
  })
  // The answer of someone whose stream a recording is about to need
  r.post('/api/schedules/:id/answer', async (ctx) => {
    const { record } = await ctx.body<{ record: boolean }>()
    return ctx.json(await s.scheduler.sharing.answer(ctx.params.id, !!record, me(ctx)))
  })
  r.post('/api/schedules/clear', (ctx) => { s.scheduler.clearFinished(me(ctx)); return ctx.json({ ok: true }) })

  r.get('/api/rules', (ctx) => ctx.json(s.scheduler.rules.list().filter((x) =>
    // (one for every channel says nothing of what it is for)
    x.channelId ? s.scheduler.fits(me(ctx), x.channelId, x.userId) : !me(ctx).kids || x.userId === me(ctx).id)))
  r.post('/api/rules', async (ctx) => {
    const b = await ctx.body<Partial<SeriesRule> & { title: string }>()
    shaped(b, { id: 'text?', title: 'text', channelId: 'text?', channelName: 'text?', created: 'number?' })
    const around = aroundAsked(b.around)
    if (b.id) theirOwn(ctx, s.scheduler.rules.get(b.id)?.userId, 'change this')
    if (b.channelId) checkParental(ctx, 'live', b.channelId)
    return ctx.json(await s.scheduler.rules.save({ ...b, around, userId: undefined }, me(ctx).id))
  })
  r.del('/api/rules/:id', (ctx) => {
    theirOwn(ctx, s.scheduler.rules.get(ctx.params.id)?.userId, 'delete this')
    s.scheduler.rules.remove(ctx.params.id); return ctx.json({ ok: true }) })
  r.post('/api/rules/preview', async (ctx) => {
    const b = await ctx.body<Pick<Partial<SeriesRule>, 'title' | 'channelId' | 'newOnly' | 'around'>>()
    shaped(b, { title: 'text?', channelId: 'text?' })
    const found = await s.scheduler.rules.upcoming(
      {
        title: String(b.title ?? ''), channelId: b.channelId, newOnly: !!b.newOnly, around: aroundAsked(b.around),
        userId: me(ctx).id,
      },
      20
    )
    return ctx.json(found.filter(({ channel }) => fitFor(me(ctx), channel))
      .map(({ p, channel }) => ({ ...p, channelId: channel.id, channelName: channel.name })))
  })
}

// The devices people watch on (Activity → Devices): what they are, what they do, how much they are used.
// Who signed in from where (data/signIns.ts).
// And one of them driving another (data/remotes.ts): the phone as the TV's remote, "play it over there".

import { readCommand } from '@broadcastr/core/remote'
import { isCast } from '../../cast/casts'
import { HttpError } from '../../http/router'
import type { Api } from './context'

export function deviceRoutes ({ r, app, s, me, isAdmin }: Api) {
  const who = (ctx: Parameters<typeof me>[0]) => ({ id: me(ctx).id, admin: isAdmin(ctx) })
  r.get('/api/devices', (ctx) => ctx.json(s.devices.list(who(ctx), ctx.device)))
  // The page telling what the server can't see: its screen, and what it can play
  r.post('/api/devices/me', async (ctx) => {
    s.devices.describe(ctx.device, await ctx.body(), String(ctx.req.headers['user-agent'] ?? ''))
    return ctx.json({ ok: true })
  })
  r.patch('/api/devices/:id', async (ctx) => {
    s.devices.rename(ctx.params.id, (await ctx.body<{ name?: string }>()).name ?? '', who(ctx))
    s.remotes.renamed()
    app.changed(['devices'])
    return ctx.json({ ok: true })
  })
  r.del('/api/devices/:id', (ctx) => {
    if (ctx.params.id === ctx.device) {
      throw new HttpError(400, 'This is the device you are using. Sign out under Settings → Profile.')
    }
    s.devices.remove(ctx.params.id, who(ctx))
    app.changed(['devices'])
    return ctx.json({ ok: true })
  })

  // Who signed in and who tried to, for whoever runs the server
  r.get('/api/admin/sign-ins', (ctx) => ctx.json(app.signIns?.list() ?? []), 'admin')

  r.get('/api/remotes', (ctx) => ctx.json(s.remotes.list(me(ctx).id, ctx.device, ctx.outside)))
  // What this page is doing, for the remotes
  r.post('/api/remotes/me', async (ctx) => {
    const b = await ctx.body<{ client?: number, state?: unknown }>()
    return ctx.json({ ok: s.remotes.report(me(ctx).id, ctx.device, b.client, b.state) })
  })
  // Watching together. The clock everybody goes by: asked several times, and the quickest answer counts
  r.get('/api/remotes/clock', (ctx) => ctx.json({ now: performance.timeOrigin + performance.now() }))
  // (this page leads: what it shows, for those that keep in step with it)
  r.post('/api/remotes/beat', async (ctx) => {
    const b = await ctx.body<{ client?: number, beat?: unknown }>()
    return ctx.json({ followers: s.remotes.beat(me(ctx).id, ctx.device, b.client, b.beat) })
  })
  // (this page follows, with a player that can't be steered: where it is, for the leader to keep time with)
  r.post('/api/remotes/pace', async (ctx) => {
    const b = await ctx.body<{ client?: number, beat?: unknown }>()
    const how = s.remotes.pace(me(ctx).id, ctx.device, b.client, b.beat)
    return ctx.json({ ok: !!how, kept: how === 'kept' })
  })
  // (this page leads, and ends it for everybody who keeps in step with it)
  r.post('/api/remotes/followers/end', async (ctx) => {
    const b = await ctx.body<{ client?: number }>()
    return ctx.json({ ended: s.remotes.endFollowers(me(ctx).id, ctx.device, b.client) })
  })
  r.post('/api/remotes/:id/follow', async (ctx) => {
    const b = await ctx.body<{ client?: number, on?: boolean }>()
    return ctx.json({ ok: s.remotes.follow(me(ctx).id, ctx.device, b.client, ctx.params.id, b.on !== false) })
  })
  r.post('/api/remotes/:id', async (ctx) => {
    const said = await ctx.body()
    if (isCast(ctx.params.id)) {
      const command = readCommand(said)
      if (!command) throw new HttpError(400, "That isn't something a remote can ask for.")
      await s.casts.send(ctx, ctx.params.id, command)
    } else s.remotes.send(me(ctx).id, ctx.device, ctx.params.id, said)
    return ctx.json({ ok: true })
  })
}

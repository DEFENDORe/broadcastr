// Server status, first-run setup, sign-in and sign-out, profiles, and the live event stream.

import type { UserPrefs } from '@broadcastr/core/prefs'
import type { User } from '@broadcastr/core/types'
import { VERSION } from '../../app'
import { HttpError, type Ctx } from '../../http/router'
import { clearCookie } from '../../http/auth'
import { ff } from '../../stream/ffmpeg'
import type { Api } from './context'

/** Tells a page that the server has been started again since it last looked */
const STARTED = Date.now()

const ADMIN_NEEDS_PASSWORD = 'An admin profile without a password only opens on the server\'s own computer.'

export function signInRoutes ({ r, app, s, me, isAdmin, setSession, client, local }: Api) {
  r.get('/api/status', (ctx) => ctx.json({
    app: 'broadcastr', version: VERSION, serverId: app.serverId, started: STARTED,
    setup: !app.auth.hasUsers, owner: ctx.owner, local: local(ctx),
    users: app.auth.users().map((u) => ({
      id: u.id,
      name: u.name,
      color: u.color,
      hasPassword: u.hasPassword,
      role: u.role,
      kids: u.kids,
    })),
    parentalPin: s.parental.pinSet,
    me: ctx.user ? { id: ctx.user.id, name: ctx.user.name } : null,
    ffmpeg: ff().ok,
  }), 'none')

  r.post('/api/setup', async (ctx) => {
    if (app.auth.hasUsers) throw new HttpError(409, 'This server is already set up.')
    const b = await ctx.body<{ name: string, password?: string }>()
    // Set up from another device (Docker, a home server): the admin must have a password, or the
    // whole network could open the profile that controls the server
    if (!b.password && !local(ctx)) {
      throw new HttpError(
        400,
        'Choose a password. Other devices can reach this server, and an admin profile without one would be open to all of them.',
        'password_required'
      )
    }
    const u = await app.auth.createUser(b.name || 'Admin', 'admin', b.password || undefined)
    setSession(ctx, app.auth.newSession(u.id, client(ctx)))
    return ctx.json({ user: u })
  }, 'none')

  r.post('/api/login', async (ctx) => {
    const b = await ctx.body<{ userId: string, password?: string, pin?: string }>()
    if (typeof b.userId !== 'string' || !b.userId) throw new HttpError(400, 'Pick a profile.')
    if (!ctx.owner && app.tooManyFailures(ctx.ip)) {
      throw new HttpError(429, 'Too many wrong passwords. Wait a few minutes and try again.')
    }
    // With a parental PIN, a grown-up profile that can be entered without its own password (no
    // password, or the desktop app, which skips them) needs the PIN, so kids can't just switch profiles
    const target = app.auth.user(b.userId)
    // An admin can browse the server's disk and change how it runs, so a passwordless admin profile
    // is never handed to another device
    if (target?.role === 'admin' && !target.hasPassword && !local(ctx)) {
      throw new HttpError(
        403,
        `${ADMIN_NEEDS_PASSWORD} Give ${target.name}'s profile a password there (Settings → Profile) to use it from this device.`,
        'admin_needs_password'
      )
    }
    if (target && !target.kids && s.parental.pinSet && (ctx.owner || !target.hasPassword)) {
      if (!b.pin) throw new HttpError(403, `Enter the parental PIN to open ${target.name}'s profile.`, 'pin_required')
      if (!s.parental.verify(b.pin, `login:${ctx.ip}`)) throw new HttpError(403, 'Wrong PIN.', 'bad_pin')
    }
    // The desktop app's own window may switch profiles without passwords
    const token = ctx.owner
      ? app.auth.newSession(b.userId, client(ctx))
      : await app.auth.login(b.userId, b.password, client(ctx)).catch((e) => {
        if ((e as HttpError).status === 401) app.noteFailure(ctx.ip)
        throw e
      })
    setSession(ctx, token)
    return ctx.json({ user: app.auth.user(b.userId), token })
  }, 'none')

  r.post('/api/logout', (ctx) => {
    if (ctx.token) app.auth.logout(ctx.token)
    ctx.res.setHeader('set-cookie', clearCookie())
    return ctx.json({ ok: true })
  }, 'none')

  r.get('/api/me', (ctx) =>
    ctx.json({
      user: me(ctx),
      prefs: s.userdata.prefs(me(ctx).id),
      streamToken: app.auth.streamToken(me(ctx).id),
      owner: ctx.owner,
    }))
  r.patch('/api/me/prefs', async (ctx) =>
    ctx.json(s.userdata.setPrefs(me(ctx).id, await ctx.body<Partial<UserPrefs>>())))
  /** Removing an admin's password from another device would lock that device out at the next sign-in */
  const keepsPassword = (ctx: Ctx, u: User | null | undefined, password: string | null | undefined) => {
    if (password === undefined || password || u?.role !== 'admin' || local(ctx)) return
    throw new HttpError(
      400,
      `${ADMIN_NEEDS_PASSWORD} Keep a password to go on using this profile from here.`,
      'admin_needs_password'
    )
  }
  r.patch('/api/me', async (ctx) => {
    const b = await ctx.body<{ name?: string, password?: string | null, color?: string }>()
    keepsPassword(ctx, me(ctx), b.password)
    return ctx.json(await app.auth.updateUser(
      me(ctx).id,
      { name: b.name, password: b.password, color: b.color },
      ctx.token
    ))
  })

  r.get('/api/users', (ctx) => ctx.json(app.auth.users()), 'admin')
  r.post('/api/users', async (ctx) => {
    const b = await ctx.body<{
      name: string
      role?: 'admin' | 'user'
      password?: string
      kids?: boolean
      maxRating?: number | null
      allowUnrated?: boolean
    }>()
    let u = await app.auth.createUser(b.name, b.role === 'admin' ? 'admin' : 'user', b.password || undefined, !!b.kids)
    if (b.kids && (b.maxRating !== undefined || b.allowUnrated !== undefined)) {
      u = await app.auth.updateUser(u.id, { maxRating: b.maxRating, allowUnrated: b.allowUnrated })
    }
    app.changed(['users'])
    return ctx.json(u)
  }, 'admin')
  r.patch(
    '/api/users/:id',
    async (ctx) => {
      const b = await ctx.body<Parameters<typeof app.auth.updateUser>[1]>()
      keepsPassword(ctx, app.auth.user(ctx.params.id), b.password)
      const u = await app.auth.updateUser(ctx.params.id, b, ctx.token)
      app.changed(['users'])
      return ctx.json(u)
    },
    'admin'
  )
  r.del('/api/users/:id', (ctx) => {
    if (ctx.params.id === me(ctx).id) throw new HttpError(400, "You can't remove your own profile.")
    app.auth.deleteUser(ctx.params.id); app.changed(['users']); return ctx.json({ ok: true })
  }, 'admin')

  r.get('/api/events', (ctx) => {
    app.events.attach(
      ctx.res,
      me(ctx).id,
      { type: 'hello', serverId: app.serverId, version: VERSION, web: app.webBuild() },
      { device: ctx.device, token: ctx.token }
    )
    if (app.notice && isAdmin(ctx)) { app.toast(app.notice.text, app.notice.kind, me(ctx).id); app.notice = undefined }
  })
}

// Server status, first-run setup, sign-in and sign-out, profiles, and the live event stream.

import type { UserPrefs } from '@broadcastr/core/prefs'
import type { SignInWhy, User } from '@broadcastr/core/types'
import { VERSION } from '../../app'
import { HttpError, type Ctx } from '../../http/router'
import { clearCookie, mustBeText, TOO_MANY } from '../../http/auth'
import { ff } from '../../stream/ffmpeg'
import { countedAs } from '../../http/whoAsks'
import { isLoopback, isPrivateIp } from '../../net/fetch'
import { lanAddresses } from '../../net/lan'
import { shaped } from '../../http/shape'
import type { Api } from './context'

/** Tells a page that the server has been started again since it last looked */
const STARTED = Date.now()

const ADMIN_NEEDS_PASSWORD = 'An admin profile without a password only opens on the server\'s own computer.'

/** Said to every wrong sign-in by name: which of the two was wrong is nobody's to find out */
const WRONG = 'Wrong name or password.'

export function signInRoutes ({ r, app, s, me, isAdmin, setSession, client, local }: Api) {
  /**
   * Who has a profile here is shown to pick from at home, and to a browser that was signed in before. Anybody
   * else out there types a name and its password, and learns nothing from a wrong one.
   */
  const byName = (ctx: Ctx) => ctx.outside && !ctx.user && !s.devices.knows(ctx)
  /**
   * A device at home that is taken for one outside only for the name it asks by: the address it could use instead.
   * That is for somebody at home alone. One that speaks for others too (a router's or a container's gateway, by its
   * number; this computer, a tunnel) gets none, as the internet may be behind it. Undefined: it is no such device.
   */
  const byOtherName = (ctx: Ctx): { address?: string } | undefined => {
    if (!ctx.homeIp || ctx.secure || ctx.proxied) return undefined
    const here = ctx.req.socket.localAddress?.replace(/^::ffff:/, '') ?? ''
    const forOthers = isLoopback(ctx.ip) || !isPrivateIp(ctx.ip) || /\.(1|254)$/.test(ctx.ip)
    const own = !forOthers && lanAddresses().includes(here)
    return { address: own ? `http://${here}:${ctx.req.socket.localPort}` : undefined }
  }
  r.get('/api/status', (ctx) => ctx.json({
    app: 'broadcastr', version: VERSION, serverId: app.serverId, started: STARTED,
    setup: !app.auth.hasUsers, local: local(ctx), outside: ctx.outside, byName: byName(ctx),
    otherName: byOtherName(ctx),
    users: byName(ctx)
      ? []
      : app.auth.users().map((u) => ({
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
    // (whoever finds a new server on the internet first would be its admin)
    if (ctx.outside) {
      throw new HttpError(403, 'Set this server up from your home network first.', 'home_only')
    }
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
    const u = await app.auth.createUser(b.name || 'Admin', 'admin', b.password || undefined, false, true)
    app.signIns?.note(ctx, { userId: u.id })
    setSession(ctx, app.auth.newSession(u.id, client(ctx)))
    return ctx.json({ user: u })
  }, 'none')

  /** Who tries a password, for counting the wrong ones (http/tries.ts) */
  const trying = (ctx: Ctx) => ({ ip: ctx.ip, outside: ctx.outside, device: s.devices.knownAs(ctx) })
  /** When the log last said that a profile was closed to strangers */
  const saidClosed = new Map<string, number>()
  /** Is it this profile's password? `asked`: what it was asked for as, when there is no such profile */
  const rightPassword = async (ctx: Ctx, u: User | undefined, asked: string, password: unknown) => {
    const who = trying(ctx)
    const profile = { id: u?.id, name: asked }
    const takeBack = app.tries.begin(who, profile)
    let right: boolean
    try {
      right = await app.auth.isPassword(u?.id, typeof password === 'string' ? password : '', ctx.outside && !who.device)
    } catch (e) {
      // (it was never looked at: too many are waiting)
      takeBack()
      throw e
    }
    if (right) takeBack()
    else if (u && app.tries.closed({ ip: ctx.ip, outside: ctx.outside }, profile)
      && Date.now() - (saidClosed.get(u.id) ?? 0) > 15 * 60_000) {
      saidClosed.set(u.id, Date.now())
      app.log('warn', 'many wrong passwords for one profile from outside the home: for a quarter of an hour '
        + 'it only opens from home and from browsers that were signed in before')
    }
    return right
  }

  /** What a sign-in that was turned down is noted as (Activity → Sign-ins); nothing: it was no try at one */
  const whyNot = (e: unknown): SignInWhy | undefined => {
    const { status, code } = e as HttpError
    if (status === 429) return 'locked'
    if (code === 'bad_password') return 'wrong'
    if (code === 'bad_pin') return 'wrong_pin'
    if (code === 'needs_password' || code === 'admin_needs_password') return 'no_password'
    return undefined
  }
  r.post('/api/login', async (ctx) => {
    const b = await ctx.body<{ userId?: string, name?: string, password?: string, pin?: string }>()
    mustBeText({ name: b.name, password: b.password, userId: b.userId, pin: b.pin })
    const known = s.devices.knows(ctx)
    let to: string | undefined
    try {
      return await signIn(ctx, b, (userId) => { to = userId })
    } catch (e) {
      const why = whyNot(e)
      // (a profile closed to new browsers is told the same as an address that has to wait)
      if (why) app.signIns?.note(ctx, { userId: to, known, why: why === 'locked' && to ? 'closed' : why })
      throw e
    }
  }, 'none')
  const signIn = async (
    ctx: Ctx,
    b: { userId?: string, name?: string, password?: string, pin?: string },
    isFor: (userId: string) => void
  ) => {
    const named = typeof b.name === 'string' && !!b.name.trim() && !b.userId
    if (!named && (typeof b.userId !== 'string' || !b.userId)) throw new HttpError(400, 'Pick a profile.')
    const who = trying(ctx)
    const asked = named ? b.name! : b.userId!
    const target = named ? app.auth.userNamed(asked) : app.auth.user(asked)
    // (at home, a profile without a password isn't kept shut by wrong ones for another)
    if ((ctx.outside || target?.hasPassword) && app.tries.waits(who)) throw new HttpError(429, TOO_MANY)
    if (target) isFor(target.id)
    if (app.tries.closed(who, { id: target?.id, name: asked })) throw new HttpError(429, TOO_MANY)
    if (!ctx.outside && !target) throw new HttpError(404, 'No such profile')
    // A profile without a password is open to whoever is at home, and to nobody else
    if (ctx.outside && !named && target && !target.hasPassword) {
      throw new HttpError(
        403,
        `${target.name}'s profile has no password, so it only opens at home. Give it one there (Settings → Profile).`,
        'needs_password'
      )
    }
    // An admin can browse the server's disk and change how it runs, so a passwordless admin profile
    // is never handed to another device
    if (!ctx.outside && target?.role === 'admin' && !target.hasPassword && !local(ctx)) {
      throw new HttpError(
        403,
        `${ADMIN_NEEDS_PASSWORD} Give ${target.name}'s profile a password there (Settings → Profile) to use it from this device.`,
        'admin_needs_password'
      )
    }
    // (outside, a name nobody has and a profile without a password are looked at as if they had one)
    if (ctx.outside || target?.hasPassword) {
      if (!await rightPassword(ctx, target, asked, b.password)) {
        throw new HttpError(401, named ? WRONG : 'Wrong password.', 'bad_password')
      }
    }
    if (!target) throw new HttpError(401, WRONG, 'bad_password')
    // With a parental PIN, a grown-up profile that can be entered without a password needs the PIN, so kids
    // can't just switch profiles
    if (!target.kids && s.parental.pinSet && !target.hasPassword) {
      if (!b.pin) throw new HttpError(403, `Enter the parental PIN to open ${target.name}'s profile.`, 'pin_required')
      if (!await s.parental.verify(b.pin, `login:${countedAs(ctx.ip)}`)) {
        throw new HttpError(403, 'Wrong PIN.', 'bad_pin')
      }
    }
    const userId = target.id
    const token = app.auth.newSession(userId, client(ctx))
    const known = !!who.device
    if (ctx.outside && !known) {
      app.log('info', 'a profile was signed in to from outside the home, in a browser not seen before')
    }
    app.signIns?.note(ctx, { userId, known })
    setSession(ctx, token)
    return ctx.json({ user: app.auth.user(userId), token })
  }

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
    }))
  r.patch('/api/me/prefs', async (ctx) =>
    ctx.json(s.userdata.setPrefs(me(ctx).id, await ctx.body<Partial<UserPrefs>>())))
  /** Removing an admin's password from another device would lock that device out at the next sign-in */
  const keepsPassword = (ctx: Ctx, u: User | null | undefined, password: string | null | undefined) => {
    if (password === undefined || password) return
    // (from outside the home no profile opens without one: whoever took it away there would be locked out)
    if (ctx.outside) {
      throw new HttpError(
        400,
        'A profile without a password only opens at home. Keep a password to go on using it from here.',
        'needs_password'
      )
    }
    if (u?.role !== 'admin' || local(ctx)) return
    throw new HttpError(
      400,
      `${ADMIN_NEEDS_PASSWORD} Keep a password to go on using this profile from here.`,
      'admin_needs_password'
    )
  }
  /**
   * A new password ends every other sign-in, so whoever sets one has to know the old one: a phone left lying about
   * signed in, or a stolen sign-in, was enough to shut a profile's owner out. (On the server's own computer it isn't
   * asked: that is where somebody who forgot theirs goes.)
   */
  const knowsPassword = async (ctx: Ctx, u: User, current: string | undefined) => {
    if (!u.hasPassword || local(ctx)) return
    const no = (text: string) => new HttpError(403, text, 'current_password')
    if (typeof current !== 'string' || !current) throw no('Type the password you have now as well.')
    if (app.tries.waits(trying(ctx))) throw new HttpError(429, TOO_MANY)
    if (!await rightPassword(ctx, u, u.name, current)) throw no("That isn't the password you have now.")
  }
  r.patch('/api/me', async (ctx) => {
    const b = await ctx.body<{ name?: string, password?: string | null, current?: string, color?: string }>()
    keepsPassword(ctx, me(ctx), b.password)
    if (b.password !== undefined) await knowsPassword(ctx, me(ctx), b.current)
    const u = await app.auth.updateUser(
      me(ctx).id,
      { name: b.name ?? undefined, password: b.password, color: b.color },
      ctx.token
    )
    // (its other devices show the name as well)
    app.changed(['users'])
    return ctx.json(u)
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
    shaped(b, { name: 'text', password: 'text?', maxRating: 'number?' })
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
      const b = await ctx.body<Parameters<typeof app.auth.updateUser>[1] & { current?: string }>()
      keepsPassword(ctx, app.auth.user(ctx.params.id), b.password)
      if (b.password !== undefined && ctx.params.id === me(ctx).id) await knowsPassword(ctx, me(ctx), b.current)
      const u = await app.auth.updateUser(ctx.params.id, { ...b, name: b.name ?? undefined }, ctx.token)
      app.changed(['users'])
      return ctx.json(u)
    },
    'admin'
  )
  r.del('/api/users/:id', (ctx) => {
    if (ctx.params.id === me(ctx).id) throw new HttpError(400, "You can't remove your own profile.")
    app.auth.deleteUser(ctx.params.id, me(ctx).id)
    app.changed(['users', 'schedules', 'rules'])
    return ctx.json({ ok: true })
  }, 'admin')

  r.get('/api/events', (ctx) => {
    app.events.attach(
      ctx.res,
      me(ctx).id,
      { type: 'hello', serverId: app.serverId, version: VERSION, web: app.webBuild() },
      { device: ctx.device, token: ctx.token, outside: ctx.outside }
    )
    if (app.notice && isAdmin(ctx)) {
      app.toast(app.notice.text, app.notice.kind, me(ctx).id)
      app.notice.told?.()
      app.notice = undefined
    }
  })
}

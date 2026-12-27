// Users and sign-in. Profiles may have a password or not (like a family TV: pick your profile).
// Sessions are random tokens kept in the database, sent as an HttpOnly cookie or a Bearer header.
// Media URLs that leave the app (VLC links) carry a separate stream token in the query string.

import { randomBytes, scrypt, timingSafeEqual, createHmac } from 'node:crypto'
import { promisify } from 'node:util'
import type { User, Role } from '@broadcastr/core/types'
import type { Db } from '../db/sqlite'
import { HttpError, partsOf, type Ctx } from './router'

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>

const COOKIE = 'bcr_session'
const SESSION_DAYS = 120

async function hashPassword (pw: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scryptAsync(pw, salt, 32)
  return `s1$${salt.toString('base64')}$${key.toString('base64')}`
}

async function checkPassword (pw: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return true
  const [v, salt, key] = stored.split('$')
  if (v !== 's1' || !salt || !key) return false
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64'), 32)
  const want = Buffer.from(key, 'base64')
  return got.length === want.length && timingSafeEqual(got, want)
}

/** The same words whichever limit it was: which one it was says something about the profile */
export const TOO_MANY = 'Too many wrong passwords. Wait a few minutes and try again.'

/**
 * Passwords are looked at a few at a time: each keeps one of the threads busy that files are read on as well.
 */
class Turns {
  private open = 0
  private queue: (() => void)[] = []
  constructor (private atOnce: number, private most: number) {}
  async run<T> (fn: () => Promise<T>): Promise<T> {
    if (this.open >= this.atOnce) {
      if (this.queue.length >= this.most) throw new HttpError(429, TOO_MANY)
      // (whoever is done hands its turn on, so `open` stays as it is)
      await new Promise<void>((resolve) => this.queue.push(resolve))
    } else this.open++
    try { return await fn() } finally {
      const next = this.queue.shift()
      if (next) next(); else this.open--
    }
  }
}

/** Compares two secrets without giving away, by how long it takes, how much of a guess was right */
function same (a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Where a profile's stream-link salt is kept: changing it ends every link made before */
const linkSalt = (userId: string) => 'linkSalt:' + userId
/** Where a profile's password for other apps is kept (api/outputs.ts) */
export const appPasswordKey = (userId: string) => 'apppw:' + userId

const COLORS = ['#4f9cff', '#ff5c7a', '#2fbf71', '#f5a524', '#a970ff', '#18c1c1', '#ff8a3d', '#e5484d']

/** What a page sends may be anything: a password that is a number can't be made into one */
export function mustBeText (all: Record<string, unknown>) {
  for (const [what, v] of Object.entries(all)) {
    if (v !== undefined && v !== null && typeof v !== 'string') throw new HttpError(400, `The ${what} must be text.`)
  }
}

function rowToUser (r: any): User {
  return {
    id: r.id,
    name: r.name,
    role: r.role as Role,
    color: r.color ?? undefined,
    kids: !!r.kids,
    maxRating: r.kids && r.max_rating ? Number(r.max_rating) : undefined,
    allowUnrated: r.kids ? !!r.allow_unrated : undefined,
    created: r.created,
    lastSeen: r.last_seen ?? undefined,
    hasPassword: !!r.pw_hash,
  }
}

export class Auth {
  /** HMAC key for stream tokens and signed proxy URLs (stable across restarts) */
  readonly secret: Buffer

  constructor (private db: Db) {
    let s = db.kvGet<string>('secret')
    if (!s) { s = randomBytes(32).toString('base64'); db.kvSet('secret', s) }
    this.secret = Buffer.from(s, 'base64')
  }

  users (): User[] {
    return this.db.all('SELECT * FROM users ORDER BY created').map(rowToUser)
  }

  user (id: string): User | undefined {
    const r = this.db.get('SELECT * FROM users WHERE id = ?', id)
    return r ? rowToUser(r) : undefined
  }

  get hasUsers () { return !!this.db.get('SELECT 1 FROM users LIMIT 1') }

  /** `first`: only as the first profile there is */
  async createUser (name: string, role: Role, password?: string, kids = false, first = false): Promise<User> {
    mustBeText({ name, password })
    name = name.trim()
    if (!name) throw new HttpError(400, 'A name is required.')
    // (this takes a moment, in which somebody else may be asking for the same: so all that is looked up comes after)
    const hash = password ? await hashPassword(password) : null
    if (first && this.hasUsers) throw new HttpError(409, 'This server is already set up.')
    if (this.db.get('SELECT 1 FROM users WHERE name = ?', name)) {
      throw new HttpError(409, `There is already a profile called "${name}".`)
    }
    const id = randomBytes(6).toString('hex')
    const count = Number(this.db.get<{ c: number }>('SELECT COUNT(*) c FROM users')?.c ?? 0)
    this.db.run('INSERT INTO users (id, name, role, color, kids, pw_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, name, role, COLORS[count % COLORS.length], kids
        ? 1
        : 0, hash, Date.now())
    return this.user(id)!
  }

  /** `keep`: the sign-in that asked for the change. A new password ends every other one of that profile. */
  async updateUser (
    id: string,
    patch: {
      name?: string
      role?: Role
      password?: string | null
      color?: string
      kids?: boolean
      maxRating?: number | null
      allowUnrated?: boolean
    },
    keep?: string | null
  ) {
    mustBeText({ name: patch.name, password: patch.password, color: patch.color, role: patch.role })
    const hash = patch.password ? await hashPassword(patch.password) : null
    const u = this.user(id)
    if (!u) throw new HttpError(404, 'No such user')
    if (patch.role && patch.role !== 'admin' && u.role === 'admin' && this.adminCount() <= 1) {
      throw new HttpError(400, 'At least one admin is needed.')
    }
    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) throw new HttpError(400, 'A name is required.')
      const clash = this.db.get<{ id: string }>('SELECT id FROM users WHERE name = ?', name)
      if (clash && clash.id !== id) throw new HttpError(409, `There is already a profile called "${name}".`)
      this.db.run('UPDATE users SET name = ? WHERE id = ?', name, id)
    }
    if (patch.role) this.db.run('UPDATE users SET role = ? WHERE id = ?', patch.role, id)
    if (patch.color) this.db.run('UPDATE users SET color = ? WHERE id = ?', patch.color, id)
    if (patch.kids !== undefined) this.db.run('UPDATE users SET kids = ? WHERE id = ?', patch.kids ? 1 : 0, id)
    if (patch.maxRating !== undefined) {
      this.db.run(
        'UPDATE users SET max_rating = ? WHERE id = ?',
        patch.maxRating && patch.maxRating >= 1 && patch.maxRating <= 3 ? Math.round(patch.maxRating) : null,
        id
      )
    }
    if (patch.allowUnrated !== undefined) {
      this.db.run('UPDATE users SET allow_unrated = ? WHERE id = ?', patch.allowUnrated ? 1 : 0, id)
    }
    if (patch.password !== undefined) {
      this.db.run(
        'UPDATE users SET pw_hash = ? WHERE id = ?',
        hash,
        id
      )
      // Whoever knew the old one is out: other devices, and links handed to other players
      this.db.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', id, keep ?? '')
      this.db.kvSet(linkSalt(id), randomBytes(9).toString('base64url'))
      // (a new one is made when it is next looked at)
      this.db.run('DELETE FROM kv WHERE key = ?', appPasswordKey(id))
    }
    const changed = this.user(id)!
    // An admin without a password only opens on the server's own computer, and that is looked at when signing in:
    // so wherever a profile that has none was open before it was made an admin, it has to sign in again
    if (changed.role === 'admin' && u.role !== 'admin' && !changed.hasPassword) {
      this.db.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', id, keep ?? '')
    }
    return changed
  }

  /**
   * `heir`: whose the recordings and series rules of that profile are from now on, as the household may go on
   * wanting them. Its reminders were for nobody else, and go.
   */
  deleteUser (id: string, heir: string) {
    const u = this.user(id)
    if (!u) return
    if (u.role === 'admin' && this.adminCount() <= 1) throw new HttpError(400, "The last admin can't be removed.")
    this.db.tx(() => {
      this.db.run(
        `DELETE FROM schedules WHERE json_extract(data, '$.userId') = ? AND json_extract(data, '$.kind') = 'remind'`, id
      )
      for (const table of ['schedules', 'series_rules']) {
        this.db.run(
          `UPDATE ${table} SET data = json_set(data, '$.userId', ?) WHERE json_extract(data, '$.userId') = ?`, heir, id
        )
      }
      for (const key of [appPasswordKey(id), linkSalt(id), 'notify:' + id]) {
        this.db.run('DELETE FROM kv WHERE key = ?', key)
      }
      this.db.run('DELETE FROM users WHERE id = ?', id)
    })
  }

  private adminCount () {
    return Number(this.db.get<{ c: number }>("SELECT COUNT(*) c FROM users WHERE role = 'admin'")?.c ?? 0)
  }

  /**
   * Strangers wait in a queue of their own: however many they are, whoever is at home, or in a browser that was
   * signed in before, doesn't stand behind them.
   */
  private strangers = new Turns(1, 20)
  private ours = new Turns(2, 50)
  private nobody?: Promise<string>

  /**
   * Is it this profile's password? Without a profile, or for one that has none: no, and it takes as long to say so.
   * `stranger`: somebody outside, in a browser nobody signed in from before.
   */
  async isPassword (userId: string | undefined, password: string, stranger: boolean): Promise<boolean> {
    const hash = userId
      ? this.db.get<{ pw_hash: string | null }>('SELECT pw_hash FROM users WHERE id = ?', userId)?.pw_hash
      : undefined
    const nobody = await (this.nobody ??= hashPassword(randomBytes(12).toString('hex')))
    const right = await (stranger ? this.strangers : this.ours).run(() => checkPassword(password, hash ?? nobody))
    return right && !!hash
  }

  /** The profile called that, however it is capitalised */
  userNamed (name: string): User | undefined {
    const r = this.db.get('SELECT * FROM users WHERE name = ? COLLATE NOCASE', name.trim())
    return r ? rowToUser(r) : undefined
  }

  newSession (userId: string, client: string) {
    const token = randomBytes(24).toString('base64url')
    const now = Date.now()
    this.db.run(
      'INSERT INTO sessions (token, user_id, created, last_used, client) VALUES (?, ?, ?, ?, ?)',
      token,
      userId,
      now,
      now,
      client.slice(0, 200)
    )
    this.db.run('UPDATE users SET last_seen = ? WHERE id = ?', now, userId)
    return token
  }

  logout (token: string) { this.db.run('DELETE FROM sessions WHERE token = ?', token) }

  /** Is this sign-in still good? (An event connection outlives the sign-in it was opened with.) */
  signedIn (token: string) { return !!this.db.get('SELECT 1 FROM sessions WHERE token = ?', token) }

  private touched = new Map<string, number>()
  userForToken (token: string): User | null {
    const r = this.db.get<any>(
      'SELECT u.*, s.last_used FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?',
      token
    )
    if (!r) return null
    if (Date.now() - Number(r.last_used) > SESSION_DAYS * 86400_000) { this.logout(token); return null }
    // Don't write on every request
    const last = this.touched.get(token) ?? 0
    if (Date.now() - last > 300_000) {
      this.touched.set(token, Date.now())
      this.db.run('UPDATE sessions SET last_used = ? WHERE token = ?', Date.now(), token)
      this.db.run('UPDATE users SET last_seen = ? WHERE id = ?', Date.now(), r.id)
    }
    return rowToUser(r)
  }

  /** Stream token: lets a media URL be opened outside the app (VLC) as this user, without the session cookie. */
  streamToken (userId: string) {
    // (a profile whose password never changed has no salt, so links made by older versions still open)
    const salt = this.db.kvGet<string>(linkSalt(userId))
    const sig = createHmac('sha256', this.secret).update(
      'stream:' + userId + (salt ? ':' + salt : '')
    ).digest('base64url').slice(0, 22)
    return `${userId}.${sig}`
  }

  userForStreamToken (t: string): User | null {
    const [id] = t.split('.')
    if (!id || !same(this.streamToken(id), t)) return null
    return this.user(id) ?? null
  }

  /** Signs a value (proxy URLs handed to the client) so the server isn't an open proxy. */
  sign (value: string) { return createHmac('sha256', this.secret).update(value).digest('base64url').slice(0, 16) }
  verify (value: string, sig: string) { return !!sig && same(this.sign(value), sig) }

  /** Fills ctx.user from the cookie / header / query token. */
  authenticate (ctx: Ctx) {
    const cookies = parseCookies(ctx.req.headers.cookie)
    const header = ctx.req.headers.authorization
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined
    const token = bearer || cookies[COOKIE]
    // A profile without a password is nobody's from outside the home: not by a sign-in made at home on a
    // device that has since left, and not by a link saved there
    const here = (u: User | null | undefined) => u && (u.hasPassword || !ctx.outside) ? u : undefined
    if (token) {
      const u = here(this.userForToken(token))
      if (u) {
        ctx.user = u
        ctx.token = token
        return
      }
    }
    const st = ctx.query.get('st')
    if (st && opensStream(ctx)) ctx.user = here(this.userForStreamToken(st)) ?? null
  }
}

/**
 * What a stream token opens: streams, recordings, and the playlist and guide made for other players.
 * These links are pasted into other apps and saved in files, so they must not be a way to anything
 * else of that profile (an admin's can download a backup with every provider login in it).
 */
const STREAMS =
  /^\/api\/(live\/|hls\/|vod\/[^/]+\/[^/]+\/|recordings\/[^/]+\/(file$|hls\/)|tuners\/[^/]+\/(stream|range)$|proxy$|proxy\/hls\/|playlist\.m3u$)/
/**
 * A path as the router reads it, which leaves out parts with nothing in them: "/api/vod/" is "/api/vod" there, the
 * list of every film, and looked like the beginning of a stream's address here. (A "/" written inside a part stays
 * in that part.)
 */
const asRouted = (pathname: string) => '/' + partsOf(pathname).map(encodeURIComponent).join('/')
/**
 * What another player opens with such a token: a channel, a film or a recording, by a link copied for it or from a
 * playlist saved long ago. (Our own players have the sign-in with them there. The parts of an iPhone's stream, which
 * may be fetched by a TV it was sent to, have only the token and are none of these.)
 */
const FOR_OTHERS = /^\/api\/(live\/|vod\/[^/]+\/[^/]+\/(file|stream)$|recordings\/[^/]+\/(file|stream)$)/
export const forOtherPlayer = (ctx: Ctx) =>
  !!ctx.user && !ctx.token && FOR_OTHERS.test(asRouted(ctx.url.pathname))
const opensStream = (ctx: Ctx) =>
  ['GET', 'HEAD'].includes(ctx.req.method ?? '') && STREAMS.test(asRouted(ctx.url.pathname))

export function parseCookies (header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const raw = part.slice(i + 1).trim()
    // Cookies on localhost are shared by every port: another app's cookie must not break ours
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw) } catch { out[part.slice(0, i).trim()] = raw }
  }
  return out
}

export function sessionCookie (token: string, secure: boolean) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`

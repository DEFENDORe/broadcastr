// Users and sign-in. Profiles may have a password or not (like a family TV: pick your profile).
// Sessions are random tokens kept in the database, sent as an HttpOnly cookie or a Bearer header.
// Media URLs that leave the app (VLC links) carry a separate stream token in the query string.

import { randomBytes, scrypt, timingSafeEqual, createHmac } from 'node:crypto'
import { promisify } from 'node:util'
import type { User, Role } from '@broadcastr/core/types'
import type { Db } from '../db/sqlite'
import { HttpError, type Ctx } from './router'

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>

const COOKIE = 'bcr_session'
const OWNER_COOKIE = 'bcr_owner'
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

  constructor (private db: Db, private ownerToken?: string) {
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

  async createUser (name: string, role: Role, password?: string, kids = false): Promise<User> {
    name = name.trim()
    if (!name) throw new HttpError(400, 'A name is required.')
    if (this.db.get('SELECT 1 FROM users WHERE name = ?', name)) {
      throw new HttpError(409, `There is already a profile called "${name}".`)
    }
    const id = randomBytes(6).toString('hex')
    const count = Number(this.db.get<{ c: number }>('SELECT COUNT(*) c FROM users')?.c ?? 0)
    this.db.run('INSERT INTO users (id, name, role, color, kids, pw_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, name, role, COLORS[count % COLORS.length], kids
        ? 1
        : 0, password ? await hashPassword(password) : null, Date.now())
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
        patch.password ? await hashPassword(patch.password) : null,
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

  deleteUser (id: string) {
    const u = this.user(id)
    if (!u) return
    if (u.role === 'admin' && this.adminCount() <= 1) throw new HttpError(400, "The last admin can't be removed.")
    this.db.run('DELETE FROM users WHERE id = ?', id)
  }

  private adminCount () {
    return Number(this.db.get<{ c: number }>("SELECT COUNT(*) c FROM users WHERE role = 'admin'")?.c ?? 0)
  }

  async login (userId: string, password: string | undefined, client: string): Promise<string> {
    const r = this.db.get<{ pw_hash: string | null }>('SELECT pw_hash FROM users WHERE id = ?', userId)
    if (!r) throw new HttpError(404, 'No such profile')
    if (r.pw_hash && !(await checkPassword(password ?? '', r.pw_hash))) {
      throw new HttpError(401, 'Wrong password.', 'bad_password')
    }
    return this.newSession(userId, client)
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

  isOwnerToken (t: string | undefined) {
    if (!t || !this.ownerToken) return false
    return same(t, this.ownerToken)
  }

  /** Fills ctx.user from the cookie / header / query token. */
  authenticate (ctx: Ctx) {
    const cookies = parseCookies(ctx.req.headers.cookie)
    ctx.owner = this.isOwnerToken(cookies[OWNER_COOKIE])
    const header = ctx.req.headers.authorization
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined
    const token = bearer || cookies[COOKIE]
    if (token) {
      const u = this.userForToken(token)
      if (u) {
        ctx.user = u
        ctx.token = token
        return
      }
    }
    const st = ctx.query.get('st')
    if (st && opensStream(ctx)) ctx.user = this.userForStreamToken(st)
  }
}

/**
 * What a stream token opens: streams, recordings, and the playlist and guide made for other players.
 * These links are pasted into other apps and saved in files, so they must not be a way to anything
 * else of that profile (an admin's can download a backup with every provider login in it).
 */
const STREAMS =
  /^\/api\/(live\/|hls\/|vod\/|recordings\/[^/]+\/(file$|hls\/)|tuners\/[^/]+\/(stream|range)$|proxy$|proxy\/hls\/|playlist\.m3u$|out\/(playlist\.m3u|guide\.xml)$)/
/**
 * A path as the router reads it, which leaves out parts with nothing in them: "/api/vod/" is "/api/vod" there, the
 * list of every film, and looked like the beginning of a stream's address here.
 */
const asRouted = (pathname: string) => '/' + pathname.split('/').filter(Boolean).join('/')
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

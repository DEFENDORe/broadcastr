// The devices people watch on: which there are, what each is doing now, and how much it has been used.
//
// A browser (and every app of ours, which is one inside) is known by a cookie of its own, given to it
// the first time somebody is signed in there; it says nothing but "the same one as before". Outside
// apps (VLC, an IPTV app) keep no cookies: there it is the app's name and the profile it signs in as.
//
// Counted here: the bytes sent to each device, and the playback problems its player told of. How long
// was watched comes from the watch history, which notes the device too.

import { createHash, randomBytes } from 'node:crypto'
import type { Socket } from 'node:net'
import type { Device, DeviceKind } from '@broadcastr/core/types'
import type { App } from '../app'
import { parseCookies } from '../http/auth'
import { HttpError, type Ctx } from '../http/router'
import { clientName } from '../stream/vodInfo'

const COOKIE = 'bcr_device'
/** Browsers keep a cookie for 400 days at most; it is renewed at every visit */
const KEEP = 400 * 86400
const DAY = 86400_000
/** How often (ms) open transfers are looked at, and what has been counted is written down */
const LOOK = 5000
const WRITE = 30_000
const ONLINE = 90_000

/** What a device says about itself, and what is remembered of it (the `data` column) */
interface About {
  kind: DeviceKind
  /** "Xbox app", "Chrome", "VLC" */
  app: string
  /** "Mac", "Windows", "iPhone"… */
  os?: string
  version?: string
  /** "Xbox Series S" */
  model?: string
  screen?: string
  /** What it can show and play beyond what every browser can: "HEVC", "Dolby" */
  can?: string[]
  ip?: string
  /** It last asked from outside the home, and when it last did */
  outside?: boolean
  outsideAt?: number
  /** …though its address was one of the home's (http/whoAsks.ts) */
  homeIp?: boolean
  /** Its browser and that one's version: an Android TV app's is as old as the TV's system */
  browser?: string
  cores?: number
  problems?: { at: number, title: string, what: string }[]
}
interface Row {
  id: string
  user_id: string | null
  name: string | null
  data: string
  created: number
  last_seen: number
}
interface Known { about: About, userId?: string, seen: number, dirty: boolean }
interface Transfer { device: string, socket: Socket, counted: number }

const midnight = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const clean = (x: unknown, n: number) => String(x ?? '').replace(/[\x00-\x1f<>]+/g, ' ').trim().slice(0, n)

/** What a request's own words (its User-Agent) say it comes from */
function readAgent (ua: string): Pick<About, 'kind' | 'app' | 'os' | 'version'> {
  const os = /Xbox/.test(ua) ? 'Xbox'
    : /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows'
      : /CrOS/.test(ua) ? 'ChromeOS'
      : /Tizen|Web0S|WebOS|SMART-?TV|BRAVIA|AppleTV/i.test(ua) ? 'TV'
      : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
      : /Linux/.test(ua) ? 'Linux'
      : undefined
  // Our own TV apps add this to their WebView's own words (clients/xbox, clients/android)
  const shell = /BroadcastrApp\/([\d.]+)/.exec(ua)
  if (shell && /Android/.test(ua)) return { kind: 'tv', app: 'Android TV app', os: 'Android TV', version: shell[1] }
  if (shell) return { kind: 'console', app: 'Xbox app', os: 'Xbox', version: shell[1] }
  if (/Electron/.test(ua)) return { kind: 'desktop', app: 'Desktop app', os }
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Chrome|CriOS/.test(ua) ? 'Chrome'
    : /Safari/.test(ua) ? 'Safari'
    : 'Browser'
  const kind: DeviceKind = os === 'Xbox' ? 'console'
    : os === 'iPhone' || (os === 'Android' && /Mobile/.test(ua)) ? 'phone'
    : os === 'iPad' || os === 'Android' ? 'tablet'
    : os === 'TV' ? 'tv'
    : 'desktop'
  return { kind, app: browser, os }
}

/** "Firefox on Mac": what a request's own words say it is, for a list of sign-ins */
export const agentName = (ua: string) => {
  if (!ua) return ''
  const a = readAgent(ua)
  return a.app === 'Browser' && !a.os ? clean(ua.split(/[/ ]/)[0], 30) : nameOf(a)
}

/** What to call it until somebody gives it a name */
const nameOf = (a: Pick<About, 'app' | 'os' | 'model' | 'kind'>) =>
  a.model || (a.kind === 'app' || a.kind === 'console' || !a.os ? a.app : `${a.app} on ${a.os}`)

export class Devices {
  private known = new Map<string, Known>()
  private transfers = new Set<Transfer>()
  /** Counted since it was last written down */
  private pending = new Map<string, { bytes: number, problems: number }>()
  /** Bytes a second, over the last look */
  private rates = new Map<string, number>()
  private since = new Map<string, number>()
  private lookedAt = Date.now()
  /** Which device a sign-in is on, as it was last written down */
  private linked = new Map<string, string>()
  private timers: ReturnType<typeof setInterval>[]
  /** What a device is watching right now (set by the server) */
  watching: () => { device?: string, title: string, how: string }[] = () => []

  constructor (private app: App) {
    this.timers = [setInterval(() => this.look(), LOOK), setInterval(() => this.write(), WRITE)]
    for (const t of this.timers) t.unref?.()
  }

  // ---------------------------------------------------------------- knowing them

  /** Every request of somebody signed in: which device it is, and how much it gets */
  follow (ctx: Ctx) {
    if (!ctx.user) return
    const ua = String(ctx.req.headers['user-agent'] ?? '')
    let id = this.fromCookie(ctx) ?? (ctx.token ? this.ofSession(ctx.token) : undefined)
    if (!id && !ctx.token) {
      // An outside app, or a link opened in one
      const app = clientName(ctx)
      id = 'app-' + createHash('sha1').update(`${ctx.user.id}|${app}`).digest('hex').slice(0, 16)
      if (!this.find(id)) this.add(id, ctx.user.id, { kind: 'app', app: app === 'browser' ? 'Other app' : app })
    } else if (!id && ctx.url.pathname === '/api/me') {
      // (only the one request every page begins with, or a page's twenty first requests would be twenty devices)
      id = randomBytes(15).toString('base64url')
      this.add(id, ctx.user.id, readAgent(ua))
    }
    if (!id) return
    ctx.device = id
    if (ctx.token && ctx.url.pathname === '/api/me') {
      ctx.res.appendHeader(
        'set-cookie',
        `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${KEEP}${ctx.secure ? '; Secure' : ''}`
      )
      // A new version of the browser, or of our app around it
      const k = this.find(id)!
      const now = readAgent(ua)
      if (now.app !== k.about.app || now.os !== k.about.os || (now.version && now.version !== k.about.version)) {
        k.about = { ...k.about, ...now }
        k.dirty = true
      }
    }
    if (ctx.token && this.linked.get(ctx.token) !== id) {
      if (this.linked.size > 5000) this.linked.clear()
      this.linked.set(ctx.token, id)
      this.app.db.run('UPDATE sessions SET device = ? WHERE token = ?', id, ctx.token)
    }
    const k = this.find(id)!
    k.seen = Date.now()
    k.userId = ctx.user.id
    if (ctx.ip && ctx.ip !== k.about.ip) { k.about.ip = ctx.ip; k.dirty = true }
    if (ctx.outside !== !!k.about.outside) { k.about.outside = ctx.outside; k.dirty = true }
    if (ctx.homeIp !== !!k.about.homeIp) { k.about.homeIp = ctx.homeIp || undefined; k.dirty = true }
    // (to the minute: it is written down when it changes. At home by the outside address isn't away from home)
    const away = ctx.outside && !ctx.homeIp
    if (away && k.seen - (k.about.outsideAt ?? 0) > 60_000) { k.about.outsideAt = k.seen; k.dirty = true }
    this.count(id, ctx)
  }

  /** A program that keeps no cookies, only its sign-in: each request of it was another device */
  private ofSession (token: string) {
    const id = this.linked.get(token)
      ?? this.app.db.get<{ device: string | null }>('SELECT device FROM sessions WHERE token = ?', token)?.device
    return id && this.find(id) ? id : undefined
  }

  /** Has somebody signed in from this browser before? (Its cookie outlives the sign-in.) */
  knows (ctx: Ctx) { return !!this.fromCookie(ctx) }
  /** …and as which device */
  knownAs (ctx: Ctx) { return this.fromCookie(ctx) }

  private fromCookie (ctx: Ctx) {
    const c = parseCookies(ctx.req.headers.cookie)[COOKIE]
    return c && /^[\w-]{20}$/.test(c) && this.find(c) ? c : undefined
  }

  private find (id: string): Known | undefined {
    const have = this.known.get(id)
    if (have) return have
    const row = this.app.db.get<Row>('SELECT * FROM devices WHERE id = ?', id)
    if (!row) return undefined
    const k = {
      about: JSON.parse(row.data) as About,
      userId: row.user_id ?? undefined,
      seen: row.last_seen,
      dirty: false,
    }
    this.known.set(id, k)
    return k
  }

  private add (id: string, userId: string, about: About) {
    const now = Date.now()
    this.app.db.run(
      'INSERT OR IGNORE INTO devices (id, user_id, data, created, last_seen) VALUES (?, ?, ?, ?, ?)',
      id, userId, JSON.stringify(about), now, now
    )
    this.known.set(id, { about, userId, seen: now, dirty: false })
  }

  /** What the page knows about the device and the server can't see */
  describe (id: string | undefined, b: {
    screen?: unknown, model?: unknown, can?: unknown, touch?: unknown, cores?: unknown, light?: unknown
  }, agent = '') {
    const k = id ? this.find(id) : undefined
    if (!k) return
    const can = Array.isArray(b.can) ? b.can.slice(0, 12).map((x) => clean(x, 20)).filter(Boolean) : undefined
    k.about = { ...k.about, screen: clean(b.screen, 30) || undefined, model: clean(b.model, 40) || k.about.model, can }
    // (an iPad calls itself a Mac)
    if (k.about.os === 'Mac' && k.about.app === 'Safari' && Number(b.touch) > 1) {
      k.about.os = 'iPad'
      k.about.kind = 'tablet'
    }
    k.about.browser = /(?:Chrome|CriOS|Firefox|FxiOS|Version)\/[\d.]+/.exec(agent)?.[0].replace('Version', 'Safari')
    k.about.cores = Math.min(Math.max(0, Math.round(Number(b.cores) || 0)), 1024) || undefined
    k.dirty = true
    this.app.log('info', `app opened: ${this.about(id!)}${b.light ? ', with simple graphics' : ''}`)
  }

  /** What it is, for finding a fault: nothing about whose it is */
  about (id: string) {
    const a = this.find(id)?.about
    if (!a) return 'a device that has gone'
    const what = [a.model, a.app, a.version, a.os !== a.app && a.os].filter(Boolean).join(' ')
    return [what, a.browser, a.screen, a.cores && `${a.cores} cores`].filter(Boolean).join(', ')
  }

  /** What it is called and what it is, in short */
  brief (id: string): { name: string, kind: DeviceKind } | undefined {
    const k = this.find(id)
    if (!k) return undefined
    const name = this.app.db.get<{ name: string | null }>('SELECT name FROM devices WHERE id = ?', id)?.name
    return { name: name || nameOf(k.about), kind: k.about.kind }
  }

  // ---------------------------------------------------------------- counting

  private count (device: string, ctx: Ctx) {
    const socket = ctx.res.socket
    if (!socket) return
    const t: Transfer = { device, socket, counted: socket.bytesWritten }
    this.transfers.add(t)
    ctx.res.on('close', () => { this.take(t); this.transfers.delete(t) })
  }

  /** (from the socket, so it is what really went out; a film goes out over hours, so it is asked now and then) */
  private take (t: Transfer) {
    const sent = t.socket.bytesWritten - t.counted
    if (sent <= 0) return
    t.counted += sent
    this.waiting(t.device).bytes += sent
    this.since.set(t.device, (this.since.get(t.device) ?? 0) + sent)
  }

  private waiting (device: string) {
    let p = this.pending.get(device)
    if (!p) this.pending.set(device, p = { bytes: 0, problems: 0 })
    return p
  }

  private look () {
    for (const t of this.transfers) this.take(t)
    const now = Date.now()
    const secs = Math.max(1, (now - this.lookedAt) / 1000)
    this.rates.clear()
    for (const [id, bytes] of this.since) this.rates.set(id, bytes / secs)
    this.since.clear()
    this.lookedAt = now
  }

  /** A player said that something went wrong there */
  problem (id: string | undefined, title: string, what: string) {
    const k = id ? this.find(id) : undefined
    if (!k) return
    this.waiting(id!).problems++
    k.about.problems = [
      { at: Date.now(), title: clean(title, 80), what: clean(what, 120) },
      ...(k.about.problems ?? []),
    ].slice(0, 10)
    k.dirty = true
  }

  private write () {
    for (const t of this.transfers) {
      this.take(t)
      const k = this.known.get(t.device)
      if (k) k.seen = Date.now()
    }
    const day = midnight(Date.now())
    this.app.db.tx(() => {
      for (const [id, p] of this.pending) {
        this.app.db.run(`INSERT INTO device_days (device, day, bytes, problems) VALUES (?, ?, ?, ?)
          ON CONFLICT (device, day) DO UPDATE SET bytes = bytes + excluded.bytes, problems = problems + excluded.problems`, id, day, p.bytes, p.problems)
        const k = this.known.get(id)
        if (k) {
          this.app.db.run(
            'UPDATE devices SET last_seen = ?, user_id = COALESCE((SELECT id FROM users WHERE id = ?), user_id) WHERE id = ?',
            k.seen, k.userId ?? null, id
          )
        }
      }
      for (const [id, k] of this.known) {
        if (k.dirty) {
          this.app.db.run('UPDATE devices SET data = ? WHERE id = ?', JSON.stringify(k.about), id)
          k.dirty = false
        }
      }
    })
    this.pending.clear()
  }

  // ---------------------------------------------------------------- showing them

  /**
   * The devices somebody may see: their own, or (an admin) everyone's. The one asking comes first, then the
   * last used.
   */
  list (who: { id: string, admin: boolean }, asking?: string): Device[] {
    this.write()
    const from = midnight(Date.now()) - 29 * DAY
    const rows = this.app.db.all<Row & { user_name: string | null, user_color: string | null }>(
      `SELECT d.*, u.name AS user_name, u.color AS user_color FROM devices d LEFT JOIN users u ON u.id = d.user_id
       WHERE ? OR d.user_id = ? OR d.id IN (SELECT device FROM plays WHERE user_id = ?)`, who.admin
         ? 1
         : 0, who.id, who.id)
    // (what other people watched on a shared TV is theirs)
    const mine = who.admin ? '' : ' AND user_id = ?'
    const args = who.admin ? [] : [who.id]
    const watched = this.app.db.all<{ device: string, kind: string, started: number, seconds: number }>(
      `SELECT device, kind, started, seconds FROM plays WHERE device IS NOT NULL AND started >= ?${mine}`,
      from,
      ...args
    )
    const used = this.app.db.all<{ device: string, day: number, bytes: number, problems: number }>(
      'SELECT * FROM device_days WHERE day >= ?',
      from
    )
    const now = this.watching()
    return rows.map((r) => {
      const k = this.find(r.id)
      const about = k?.about ?? JSON.parse(r.data) as About
      const days = Array.from({ length: 30 }, (_, i) => ({
        day: midnight(from + i * DAY + DAY / 2),
        seconds: 0,
        bytes: 0,
      }))
      const at = (t: number) => days.find((d) => d.day === midnight(t))
      const byKind = { live: 0, movie: 0, series: 0, other: 0 }
      let plays = 0
      for (const p of watched) {
        if (p.device !== r.id) continue
        const d = at(p.started)
        if (d) d.seconds += p.seconds
        byKind[p.kind === 'live' || p.kind === 'catchup' ? 'live'
          : p.kind === 'movie' ? 'movie'
          : p.kind === 'episode' ? 'series'
          : 'other'] += p.seconds
        plays++
      }
      let problems = 0
      for (const u of used) {
        if (u.device !== r.id) continue
        const d = at(u.day)
        if (d) d.bytes += u.bytes
        if (u.day >= from + 23 * DAY) problems += u.problems
      }
      const seen = Math.max(r.last_seen, k?.seen ?? 0)
      const open = [...this.transfers].some((t) => t.device === r.id)
      return {
        id: r.id,
        name: r.name || nameOf(about),
        named: !!r.name,
        kind: about.kind,
        app: about.app,
        os: about.os,
        version: about.version,
        model: about.model,
        screen: about.screen,
        can: about.can,
        ip: about.ip,
        outside: about.outside || undefined,
        outsideAt: about.outsideAt,
        homeIp: about.homeIp,
        userName: r.user_name ?? undefined,
        userColor: r.user_color ?? undefined,
        first: r.created,
        seen,
        online: open || Date.now() - seen < ONLINE,
        current: r.id === asking,
        now: now.filter((n) => n.device === r.id).map(({ title, how }) => ({ title, how })),
        rate: Math.round(this.rates.get(r.id) ?? 0),
        days,
        byKind,
        plays,
        problems,
        lastProblems: about.problems ?? [],
        recent: this.app.db.all<{ title: string, sub: string | null, started: number, seconds: number }>(
          `SELECT title, sub, started, seconds FROM plays WHERE device = ?${mine} ORDER BY started DESC LIMIT 6`,
          r.id,
          ...args
        ).map((p) => ({ ...p, sub: p.sub ?? undefined })),
      }
    }).sort((a, b) =>
      Number(b.current) - Number(a.current) || Number(b.now.length > 0) - Number(a.now.length > 0) || b.seen - a.seen)
  }

  private mine (id: string, who: { id: string, admin: boolean }) {
    const row = this.app.db.get<Row>('SELECT * FROM devices WHERE id = ?', id)
    if (!row || (!who.admin && row.user_id !== who.id)) {
      throw new HttpError(404, 'That device is no longer in the list.')
    }
    return row
  }

  rename (id: string, name: string, who: { id: string, admin: boolean }) {
    this.mine(id, who)
    this.app.db.run('UPDATE devices SET name = ? WHERE id = ?', clean(name, 40) || null, id)
  }

  /** Signs a device out and forgets it. It is a new one when somebody signs in there again. */
  remove (id: string, who: { id: string, admin: boolean }) {
    this.mine(id, who)
    this.pending.delete(id)
    this.known.delete(id)
    this.app.db.tx(() => {
      this.app.db.run('DELETE FROM sessions WHERE device = ?', id)
      this.app.db.run('DELETE FROM device_days WHERE device = ?', id)
      this.app.db.run('UPDATE plays SET device = NULL WHERE device = ?', id)
      this.app.db.run('DELETE FROM devices WHERE id = ?', id)
    })
    for (const t of this.transfers) if (t.device === id) t.socket.destroy()
  }

  close () {
    for (const t of this.timers) clearInterval(t)
    try { this.write() } catch { /* the database has closed first */ }
  }
}

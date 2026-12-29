// broadcastr as a source for other apps:
//
//   Xtream Codes API   xtream.ts   for IPTV apps
//   HDHomeRun          hdhr.ts     for Plex, Jellyfin and Emby live TV/DVR
//   M3U + XMLTV        lists.ts    /get.php and /xmltv.php, as an Xtream provider has them
//
// This file has what they share: who is asking, the numbers items go by, and what may be offered.
//
// Every stream goes through broadcastr, so channels are shared (one provider connection per
// channel, however many apps watch), Dolby/DTS sound is converted, and the apps never see the
// provider's address or login. Each profile has its own app password; the HDHomeRun tuner (which
// can't sign in) is off until an admin turns it on, and has the server's whole lineup.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { episodeLabel } from '@broadcastr/core/lib/episodeNumbers'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { Movie, Series, User } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Devices } from '../data/devices'
import type { Meta } from '../data/meta'
import type { Parental } from '../data/parental'
import type { Queries } from '../data/queries'
import type { Viewer } from '../data/viewer'
import type { UserData } from '../data/userdata'
import { appPasswordKey } from '../http/auth'
import { makeCtx, sendError, HttpError, type Ctx } from '../http/router'
import { lanAddresses } from '../net/lan'
import { streamLive } from '../stream/live'
import type { Tuners } from '../stream/tuners'
import type { Vod } from '../stream/vod'
import { clientName } from '../stream/vodInfo'
import { HdHomeRun } from './hdhr'
import { breathe } from './longAnswer'
import { Lists } from './lists'
import { XtreamApi } from './xtream'

export interface OutputServices {
  devices: Devices
  queries: Queries
  userdata: UserData
  tuners: Tuners
  vod: Vod
  meta: Meta
  parental: Parental
}

export class Outputs {
  /** Stable small numbers for items (Xtream apps and HDHomeRun need numeric ids) */
  private nums = new Map<string, number>()
  private ids = new Map<number, string>()

  readonly lists: Lists
  readonly hdhr: HdHomeRun
  private xtream: XtreamApi

  constructor (private app: App, private s: OutputServices) {
    this.lists = new Lists(app, s, this)
    this.hdhr = new HdHomeRun(app, s, this)
    this.xtream = new XtreamApi(app, s, this)
    this.readNumbers()
    app.onNumbersMoved = () => this.readNumbers()
  }

  /** The numbers there are: read at the start, and again when titles took theirs along to another id (carry.ts) */
  private readNumbers () {
    this.nums.clear()
    this.ids.clear()
    for (const r of this.app.db.all<{ n: number, item_id: string }>('SELECT n, item_id FROM out_ids')) this.keep(r)
  }
  private keep ({ n, item_id: id }: { n: number, item_id: string }) { this.nums.set(id, n); this.ids.set(n, id) }

  /** Its number in the database, which gives it one if it has none */
  private numbered (id: string) {
    this.app.db.run('INSERT INTO out_ids (item_id) VALUES (?) ON CONFLICT (item_id) DO NOTHING', id)
    return this.app.db.get<{ n: number, item_id: string }>('SELECT n, item_id FROM out_ids WHERE item_id = ?', id)!
  }

  num (id: string): number {
    const known = this.nums.get(id)
    if (known !== undefined) return known
    const row = this.numbered(id)
    this.keep(row)
    return row.n
  }
  /** Numbers for a whole list, some thousand in a transaction: the first time there may be a hundred thousand */
  async numberAll (ids: string[]) {
    const missing = ids.filter((id) => !this.nums.has(id))
    for (let i = 0; i < missing.length; i += 5000) {
      if (i) await breathe()
      // (known here once they are written: none is, if one of them can't be)
      const rows = this.app.db.tx(() => missing.slice(i, i + 5000).map((id) => this.numbered(id)))
      for (const r of rows) this.keep(r)
    }
  }
  idOf (n: number) { return this.ids.get(n) }

  // ---------------------------------------------------------------- app passwords

  /** Each profile's password for apps (separate from its sign-in password, shown in Settings → Devices & apps) */
  appPassword (userId: string, regenerate = false): string {
    const key = appPasswordKey(userId)
    let pw = regenerate ? undefined : this.app.db.kvGet<string>(key)
    if (!pw) {
      pw = randomBytes(9).toString('base64url').replace(/[-_]/g, '').slice(0, 10).toLowerCase()
      this.app.db.kvSet(key, pw)
    }
    return pw
  }
  /** The username apps use: the profile name without spaces */
  appUsername (u: User) { return u.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '') || u.id }

  userFor (username: string | null, password: string | null): User | null {
    if (!username || !password) return null
    const want = username.toLowerCase()
    const said = Buffer.from(password)
    for (const u of this.app.auth.users()) {
      if (this.appUsername(u) !== want && u.id !== username) continue
      const pw = this.app.db.kvGet<string>(appPasswordKey(u.id))
      // (compared as bytes: a letter with an accent is more than one, and only what is as long can be compared)
      const right = Buffer.from(pw ?? '')
      if (right.length && right.length === said.length && timingSafeEqual(right, said)) return u
    }
    return null
  }

  /**
   * Why one of the ways other apps use this server isn't to be had: an admin turned it off. Undefined: it is on.
   * (What plays from a playlist comes by the same addresses as for an app that signed in: `streams`.)
   */
  off (what: 'xtream' | 'playlist' | 'guide' | 'streams', ctx?: Ctx): HttpError | undefined {
    const st = this.app.settings
    // From outside the home only if an admin said so: these links carry a login, and are saved in other apps
    if (ctx?.outside && !ctx.token && !st.outOutside) {
      return new HttpError(
        403,
        'Other apps can only use this server at home. An admin can allow it from anywhere in Settings → Remote access.',
        'off'
      )
    }
    const on = what === 'xtream' ? st.outXtream : what === 'playlist' ? st.outPlaylist : what === 'guide' ? st.outGuide
      : st.outXtream || st.outPlaylist
    if (on) return undefined
    const name = what === 'xtream' ? 'Signing in with an IPTV app' : what === 'playlist' ? 'The M3U playlist'
      : what === 'guide' ? 'The XMLTV guide' : 'Playing in other apps'
    return new HttpError(403, `${name} is turned off on this server. An admin can turn it on in Settings → Devices & apps.`, 'off')
  }

  /** The port the server itself listens on (server.ts says which) */
  mainPort = 0

  base (ctx: Ctx) {
    const proto = ctx.secure ? 'https' : 'http'
    return `${proto}://${ctx.req.headers.host ?? 'localhost:' + (ctx.req.socket.localPort ?? 7700)}`
  }

  // ---------------------------------------------------------------- dispatch

  /** Handles the paths other apps expect at the server's root. Returns false for anything else. */
  handle (req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    // A channel's address without its first word ("/<user>/<password>/7.ts"): providers have it too, and some apps
    // make it. From here on it is the long one, which the log knows to leave the login out of.
    if (/^\/(?!(live|movie|series|timeshift|api)\/)[^/]+\/[^/]+\/\d+(\.ts)?$/.test(url.pathname)) {
      url.pathname = '/live' + url.pathname
    }
    const p = url.pathname
    const isXtream = p === '/player_api.php'
      || p === '/get.php'
      || p === '/xmltv.php'
      || p === '/panel_api.php'
      || /^\/(live|movie|series|timeshift)\/[^/]+\/[^/]+\/.+/.test(p)
    const hd = p.startsWith('/hdhr/') ? p.slice(5) : p
    const isHdhr = [
      '/discover.json', '/lineup.json', '/lineup_status.json', '/lineup.post', '/device.xml', '/guide.xml',
    ].includes(hd)
      && (hd !== '/guide.xml' || p.startsWith('/hdhr/'))
      || /^\/auto\/v[\d.]+$/.test(hd)
    if (!isXtream && !isHdhr) return false
    const ctx = makeCtx(req, res, url)
    const run = isXtream ? this.xtream.serve(ctx, p) : this.hdhr.serve(ctx, hd)
    run.catch((e) => sendError(ctx, e))
    return true
  }

  // ---------------------------------------------------------------- parental controls

  /** Apps can't ask for a PIN: locked things, and what a kids profile can't see, aren't offered */
  visible (viewer: Viewer, kind: 'movie' | 'series', x: Movie | Series) {
    return !this.s.parental.vodLocked(kind, x) && this.s.queries.kidsOk(viewer, x)
  }

  /** …and can't be played by guessing a stream number either */
  allowed (viewer: Viewer, kind: 'live' | 'movie' | 'episode', id: string) {
    const no = () => new HttpError(403, 'Not available (locked, or not for this profile).', 'locked')
    if (kind === 'live') {
      const ch = this.s.queries.channel(id)
      if (ch && (this.s.parental.channelLocked(ch) || (viewer.kids && ADULT.test(ch.group)))) throw no()
    } else if (kind === 'movie') {
      const m = this.s.queries.movie(id)
      if (m && !this.visible(viewer, 'movie', m)) throw no()
    } else {
      const e = this.s.queries.episode(id)
      const x = e && this.s.queries.series(e.seriesKey)
      if (x && !this.visible(viewer, 'series', x)) throw no()
    }
  }

  /** What goes in watch history for a movie or episode an app streams */
  historyEntry (kind: 'movie' | 'episode', id: string, fallback: string): NonNullable<Ctx['appPlay']> {
    const q = this.s.queries
    if (kind === 'movie') {
      const m = q.movie(id)
      return { kind, itemId: id, groupId: id, title: m ? displayTitle(m.name) : fallback, image: m?.poster }
    }
    const e = q.episode(id)
    const sr = e ? q.series(e.seriesKey) : undefined
    return {
      kind,
      itemId: id,
      groupId: e?.seriesKey ?? id,
      title: sr ? displayTitle(sr.name) : fallback,
      sub: e ? `${episodeLabel(e)} · ${e.title}` : undefined,
      image: sr?.poster,
    }
  }

  // ---------------------------------------------------------------- live streams for apps

  /**
   * A channel as one continuous MPEG-TS stream (shares the channel's tuner with everyone else). `hdhr`: for the
   * HDHomeRun tuner, which is nobody's: `user` only answers for it, and it goes in no history.
   */
  async liveStream (ctx: Ctx, channelId: string, user: User, client: string, hdhr = false) {
    const ch = this.s.queries.channel(channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    if (this.app.isBlocked(user.id, ch.id)) {
      throw new HttpError(403, 'An admin stopped this channel. Try again in a minute.', 'stopped')
    }
    if (!ctx.device) { ctx.user = user; this.s.devices.follow(ctx) }
    const userName = hdhr ? 'HDHomeRun tuner' : user.name
    const label = `${userName}: ${ch.name} (${client})`
    const name = clientName(ctx)
    client = name === 'browser' ? client : name
    const open = (signal: AbortSignal) => this.s.tuners.open(ch, 'original', { label, signal })
    let started: number | null
    try {
      started = await streamLive(ctx.res, open, { userId: user.id, userName, client, device: ctx.device }, 188 * 7000)
    } catch (e) {
      if ((e as { code?: string }).code !== 'connection_limit') throw e
      // No stream to be had: "not now", in the way a tuner says it. (Answered here, as a full provider is no fault
      // of the server's, to be logged as one each time an app asks again.)
      if (hdhr) ctx.res.setHeader('x-hdhomerun-error', '805 All Tuners In Use')
      return ctx.json({ error: (e as Error).message, code: 'connection_limit' }, 503)
    }
    if (started === null || hdhr) return
    // Outside apps keep no history of their own: count what they watched here
    const epg = ch.epgKey
      ? this.app.db.get<{ title: string }>(
        'SELECT title FROM programmes WHERE epg_key = ? AND start <= ? AND stop > ? LIMIT 1',
        ch.epgKey, started, started
      )
      : undefined
    const seconds = Math.round((Date.now() - started) / 1000)
    this.s.userdata.appPlay(
      user.id,
      {
        kind: 'live',
        itemId: ch.id,
        groupId: ch.id,
        title: ch.name,
        sub: epg?.title,
        image: ch.logo,
        started,
        client,
        device: ctx.device,
      },
      seconds
    )
  }

  /** What to show in Settings → Devices & apps */
  info (ctx: Ctx, user: User) {
    // (asked over the door for outside, the socket's port is that door's)
    const lan = lanAddresses().map((ip) => `http://${ip}:${this.mainPort || ctx.req.socket.localPort}`)
    const here = this.base(ctx)
    // What only works at home is given with the home's address, also to a page opened by the outside one:
    // the tuner always, other apps unless they are allowed from outside
    const byDoor = (ctx.req.socket as { encrypted?: boolean }).encrypted === true
    const home = (ctx.outside || byDoor) && lan[0] ? lan[0] : here
    const base = this.app.settings.outOutside ? here : home
    // Listening only to this computer (the desktop app until "Let other devices connect" is on)?
    const { server } = ctx.req.socket as { server?: { address?: () => { address?: string } | string | null } }
    const addr = server?.address?.()
    const localOnly = !!addr && typeof addr === 'object' && (addr.address === '127.0.0.1' || addr.address === '::1')
    const u = this.appUsername(user), pw = this.appPassword(user.id)
    const st = this.app.auth.streamToken(user.id)
    return {
      server: here, lan, localOnly,
      // (each way of being a source for other apps can be turned off)
      on: { xtream: !this.off('xtream'), playlist: !this.off('playlist'), guide: !this.off('guide') },
      xtream: { server: base, username: u, password: pw },
      m3u: `${base}/get.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(pw)}&type=m3u_plus&output=ts`,
      xmltv: `${base}/xmltv.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(pw)}`,
      legacyM3u: `${base}/api/playlist.m3u?st=${st}`,
      hdhr: {
        enabled: !!this.app.settings.hdhrEnabled,
        address: `${home}/hdhr`,
        guide: `${home}/hdhr/guide.xml`,
        tuners: this.app.settings.hdhrTuners || 4,
        deviceId: this.hdhr.deviceId(),
      },
    }
  }
}


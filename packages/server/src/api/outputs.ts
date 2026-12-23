// broadcastr as a source for other apps:
//
//   Xtream Codes API   xtream.ts   for IPTV apps
//   HDHomeRun          hdhr.ts     for Plex, Jellyfin and Emby live TV/DVR
//   M3U + XMLTV        lists.ts    /api/out/playlist.m3u?st=…, /api/out/guide.xml?st=…
//
// This file has what they share: who is asking, the numbers items go by, and what may be offered.
//
// Every stream goes through broadcastr, so channels are shared (one provider connection per
// channel, however many apps watch), Dolby/DTS sound is converted, and the apps never see the
// provider's address or login. Each profile has its own app password; the HDHomeRun tuner (which
// can't sign in) is off until an admin turns it on and picks whose channel list it shows.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { Movie, Series, User } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Devices } from '../data/devices'
import type { Meta } from '../data/meta'
import type { Parental } from '../data/parental'
import type { Queries, Viewer } from '../data/queries'
import type { UserData } from '../data/userdata'
import { appPasswordKey } from '../http/auth'
import { makeCtx, sendError, HttpError, type Ctx } from '../http/router'
import { lanAddresses } from '../net/lan'
import { streamLive } from '../stream/live'
import type { Tuners } from '../stream/tuners'
import type { Vod } from '../stream/vod'
import { clientName } from '../stream/vodInfo'
import { HdHomeRun } from './hdhr'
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
    this.lists = new Lists(s, this)
    this.hdhr = new HdHomeRun(app, s, this)
    this.xtream = new XtreamApi(app, s, this)
    for (const r of this.app.db.all<{ n: number, item_id: string }>('SELECT n, item_id FROM out_ids')) {
      this.nums.set(r.item_id, r.n)
      this.ids.set(r.n, r.item_id)
    }
  }

  num (id: string): number {
    const known = this.nums.get(id)
    if (known !== undefined) return known
    this.app.db.run('INSERT OR IGNORE INTO out_ids (item_id) VALUES (?)', id)
    const n = this.app.db.get<{ n: number }>('SELECT n FROM out_ids WHERE item_id = ?', id)!.n
    this.nums.set(id, n); this.ids.set(n, id)
    return n
  }
  /** Numbers for a whole list at once (one transaction) */
  numberAll (ids: string[]) {
    const missing = ids.filter((id) => !this.nums.has(id))
    if (missing.length) this.app.db.tx(() => { for (const id of missing) this.num(id) })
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
    for (const u of this.app.auth.users()) {
      if (this.appUsername(u) !== want && u.id !== username) continue
      const pw = this.app.db.kvGet<string>(appPasswordKey(u.id))
      if (pw && pw.length === password.length && timingSafeEqual(Buffer.from(pw), Buffer.from(password))) return u
    }
    return null
  }

  /**
   * Why one of the ways other apps use this server isn't to be had: an admin turned it off. Undefined: it is on.
   * (What plays from a playlist comes by the same addresses as for an app that signed in: `streams`.)
   */
  off (what: 'xtream' | 'playlist' | 'guide' | 'streams'): HttpError | undefined {
    const st = this.app.settings
    const on = what === 'xtream' ? st.outXtream : what === 'playlist' ? st.outPlaylist : what === 'guide' ? st.outGuide
      : st.outXtream || st.outPlaylist
    if (on) return undefined
    const name = what === 'xtream' ? 'Signing in with an IPTV app' : what === 'playlist' ? 'The M3U playlist'
      : what === 'guide' ? 'The XMLTV guide' : 'Playing in other apps'
    return new HttpError(403, `${name} is turned off on this server. An admin can turn it on in Settings → Devices & apps.`, 'off')
  }

  base (ctx: Ctx) {
    const proto = ctx.req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'
    return `${proto}://${ctx.req.headers.host ?? 'localhost:' + (ctx.req.socket.localPort ?? 7700)}`
  }

  // ---------------------------------------------------------------- dispatch

  /** Handles the paths other apps expect at the server's root. Returns false for anything else. */
  handle (req: IncomingMessage, res: ServerResponse, url: URL): boolean {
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
      sub: e ? `S${e.season}E${e.episode} · ${e.title}` : undefined,
      image: sr?.poster,
    }
  }

  // ---------------------------------------------------------------- live streams for apps

  /** A channel as one continuous MPEG-TS stream (shares the channel's tuner with everyone else) */
  async liveStream (ctx: Ctx, channelId: string, user: User, client: string) {
    const ch = this.s.queries.channel(channelId)
    if (!ch) throw new HttpError(404, 'No such channel')
    if (this.app.isBlocked(user.id, ch.id)) {
      throw new HttpError(403, 'An admin stopped this channel. Try again in a minute.', 'stopped')
    }
    if (!ctx.device) { ctx.user = user; this.s.devices.follow(ctx) }
    const label = `${user.name}: ${ch.name} (${client})`
    const name = clientName(ctx)
    client = name === 'browser' ? client : name
    const open = () => this.s.tuners.open(ch, 'original', { label })
    const started = await streamLive(
      ctx.res,
      open,
      { userId: user.id, userName: user.name, client, device: ctx.device },
      188 * 7000
    )
    if (started === null) return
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
    const base = this.base(ctx)
    const lan = lanAddresses().map((ip) => `http://${ip}:${ctx.req.socket.localPort}`)
    // Listening only to this computer (the desktop app until "Let other devices connect" is on)?
    const { server } = ctx.req.socket as { server?: { address?: () => { address?: string } | string | null } }
    const addr = server?.address?.()
    const localOnly = !!addr && typeof addr === 'object' && (addr.address === '127.0.0.1' || addr.address === '::1')
    const u = this.appUsername(user), pw = this.appPassword(user.id)
    const st = this.app.auth.streamToken(user.id)
    return {
      server: base, lan, localOnly,
      // (each way of being a source for other apps can be turned off)
      on: { xtream: !this.off('xtream'), playlist: !this.off('playlist'), guide: !this.off('guide') },
      xtream: { server: base, username: u, password: pw },
      m3u: `${base}/get.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(pw)}&type=m3u_plus&output=ts`,
      xmltv: `${base}/xmltv.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(pw)}`,
      legacyM3u: `${base}/api/playlist.m3u?st=${st}`,
      hdhr: {
        enabled: !!this.app.settings.hdhrEnabled,
        address: `${base}/hdhr`,
        guide: `${base}/hdhr/guide.xml`,
        tuners: this.app.settings.hdhrTuners || 4,
        userId: this.app.settings.hdhrUserId || '',
        favoritesOnly: !!this.app.settings.hdhrFavoritesOnly,
        deviceId: this.hdhr.deviceId(),
      },
    }
  }
}


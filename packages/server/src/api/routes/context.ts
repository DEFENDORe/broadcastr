// What every group of routes is handed: the router, the app, the services, and the small helpers
// they share (who is asking, are they allowed, is this the server's own computer).

import type { Channel, EpgSource, Movie, Recording, Series, Source } from '@broadcastr/core/types'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import type { SystemStats } from '../../net/system'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { fitFor, type Parental } from '../../data/parental'
import type { Joins } from '../../data/joins'
import type { Looks } from '../../data/looks'
import type { Lineup } from '../../data/lineup'
import type { GuideShifts } from '../../data/guideShift'
import type { MyGroups } from '../../data/myGroups'
import type { App } from '../../app'
import { Router, HttpError, type Ctx } from '../../http/router'
import { sessionCookie } from '../../http/auth'
import type { Catalog } from '../../data/catalog'
import type { Queries } from '../../data/queries'
import type { UserData } from '../../data/userdata'
import type { Meta } from '../../data/meta'
import type { ProgrammesOnTv } from '../../data/onTv'
import type { Sports } from '../../data/sports'
import type { Tuners } from '../../stream/tuners'
import { type HlsSessions } from '../../stream/hls'
import type { Vod } from '../../stream/vod'
import type { Recorder } from '../../record/recorder'
import type { Scheduler } from '../../record/scheduler'
import type { MediaLibrary } from '../../library/library'
import type { MediaServers } from '../../library/servers'
import type { Outputs } from '../outputs'
import type { Devices } from '../../data/devices'
import type { PlayLog } from '../../data/playLog'
import type { Casts } from '../../cast/casts'
import type { Remotes } from '../../data/remotes'
import type { Backups } from '../../backup/backups'
import type { Updates } from '../../data/updates'
import type { Notifier } from '../../data/notify'
import type { ForYou } from '../../data/forYou'
import type { NewEpisodes } from '../../data/newEpisodes'
import type { Images } from '../../http/images'
import type { Remote } from '../../remote/remote'
import { isLoopback, onlyPublic } from '../../net/fetch'

/** The Host header of a request made to this computer as itself */
const OWN_NAME = /^(([\w-]+\.)*localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?$/i

/**
 * Settings that reach into the server's computer or its network: which programs it runs and where it writes,
 * whose word it takes for who is asking, and what it lets in from outside. Changed from the home network only.
 */
const HOME_ONLY: (keyof ServerSettings)[] = [
  'ffmpegPath', 'recordingsDir', 'backupCopyDir', 'vaapiDevice', 'allowLan', 'allowRemote', 'trustedProxies',
  'adminOutside', 'remote', 'remoteDomain', 'remotePort', 'remoteOpenPort', 'acmeApi',
  'outOutside', 'notifyServer', 'tmdbApi', 'sportsApi',
]

export interface Services {
  catalog: Catalog
  queries: Queries
  userdata: UserData
  meta: Meta
  onTv: ProgrammesOnTv
  sports: Sports
  tuners: Tuners
  playLog: PlayLog
  vod: Vod
  recorder: Recorder
  system: SystemStats
  scheduler: Scheduler
  library: MediaLibrary
  servers: MediaServers
  parental: Parental
  joins: Joins
  looks: Looks
  lineup: Lineup
  shifts: GuideShifts
  myGroups: MyGroups
  outputs: Outputs
  images: Images
  hls: HlsSessions
  devices: Devices
  remotes: Remotes
  casts: Casts
  backups: Backups
  notifier: Notifier
  newEpisodes: NewEpisodes
  forYou: ForYou
  updates: Updates
  /** Remote access, once the server listens (remote/remote.ts) */
  remote: { now?: Remote }
}

/** The channel a recording was made from, as it was then (one from before that was kept: as much as is known) */
const channelOf = (r: Recording): Channel => ({
  id: r.channelId, name: r.channelName, sourceId: r.sourceId ?? r.channelId.split(':')[0], group: r.group ?? '',
  ...(r.given ? { given: r.given } : {}),
})

export function makeApi (app: App, s: Services) {
  const r = new Router()
  const me = (ctx: Ctx) => ctx.user!
  const isAdmin = (ctx: Ctx) => ctx.user?.role === 'admin'
  /**
   * Who is asking, with what they chose. Somebody who chose no language has their device's: the first one its
   * browser asks pages in. (Another app says none, and gets English.)
   */
  const viewer = (ctx: Ctx) => {
    const v = s.userdata.viewer(me(ctx))
    if (v.prefs.lang) return v
    const lang = /^[a-z]{2}\b/i.exec(String(ctx.req.headers['accept-language'] ?? ''))?.[0].toLowerCase()
    return lang ? { ...v, prefs: { ...v.prefs, lang } } : v
  }
  /** Who an unlock (the parental PIN) belongs to: this sign-in */
  const unlockKey = (ctx: Ctx) => ctx.token ?? `user:${ctx.user?.id ?? ctx.ip}`
  /**
   * Whose wrong PINs are counted together: a profile's. (Counted for each sign-in or each address, another one of
   * those was five more tries, and a PIN of four digits a matter of patience.)
   */
  const pinTries = (ctx: Ctx) => `pin:${ctx.user?.id ?? ''}`
  const secure = (ctx: Ctx) => ctx.secure
  const setSession = (ctx: Ctx, token: string) => ctx.res.setHeader('set-cookie', sessionCookie(token, ctx.secure))
  const client = (ctx: Ctx) => String(ctx.req.headers['x-client'] || ctx.req.headers['user-agent'] || '').slice(0, 200)
  /**
   * Is this request from the server's own computer, a browser on the same machine? Anything
   * that came through a reverse proxy counts as another device: it carries a header proxies add, or asks for the
   * server by its public name rather than as this computer.
   * (The name check also stops a web page elsewhere from reaching in through a DNS trick.)
   */
  const local = (ctx: Ctx) =>
    isLoopback(ctx.ip) && !ctx.proxied && !ctx.outside && OWN_NAME.test(ctx.req.headers.host ?? '')
  /**
   * What reaches into the server's computer (its folders, its backups, which programs it runs) is done from the
   * home network: a stolen admin password is then not the computer too. An admin who runs a server elsewhere
   * says so (`adminOutside`), from inside.
   */
  const fromHome = (ctx: Ctx, what: string) => {
    if (!ctx.outside || app.settings.adminOutside) return
    throw new HttpError(
      403,
      `${what} can only be done from your home network. (An admin can allow it from anywhere in Settings → Remote access, at home.)`,
      'home_only'
    )
  }

  /** To ask before server settings are changed, whichever way they come (the settings page, a backup file) */
  const maySet = (ctx: Ctx, b: Partial<ServerSettings> | undefined) => {
    if (HOME_ONLY.some((k) => b?.[k] !== undefined && b[k] !== app.settings[k])) {
      fromHome(ctx, "Changing what reaches into the server's computer or its network")
    }
  }
  /** The same for where a playlist or a guide is read from: anything but a web address is a file on the server */
  const mayRead = (ctx: Ctx, address: string | undefined, was: string | undefined) => {
    if (address && address !== was && !/^https?:\/\//i.test(address)) {
      fromHome(ctx, "Reading a file on the server's disk")
    }
  }

  const fromAway = (ctx: Ctx) => ctx.outside && !app.settings.adminOutside
  /** Whatever this asks for is asked of the internet only, for an admin outside: never of the home's other devices */
  const asking = <T>(ctx: Ctx, fn: () => Promise<T>) => (fromAway(ctx) ? onlyPublic.run(true, fn) : fn())
  /**
   * The same for a source or a guide that is saved: it is read later on, and again every day. An address chosen
   * outside goes on being one for the internet only until somebody saves it at home.
   */
  type Read = Pick<Source & EpgSource, 'server' | 'url' | 'epgUrl' | 'publicOnly'>
  const readsPublic = (ctx: Ctx, b: Read, had: Read | undefined) => {
    if (!fromAway(ctx)) return undefined
    const same = b.server === had?.server && b.url === had?.url && b.epgUrl === had?.epgUrl
    return had && same ? had.publicOnly : true
  }

  /** What was asked for by its id, unless there is none or it isn't for this kids profile: it is told the same */
  const found = <T extends Channel | Movie | Series>(ctx: Ctx, x: T | undefined, isChannel = false): T => {
    if (x && (isChannel ? fitFor(me(ctx), x) : s.queries.kidsOk(viewer(ctx), x))) return x
    throw new HttpError(404, isChannel ? 'No such channel' : 'Not found')
  }

  /** Locked channels and categories need the PIN; kids profiles can't play what's hidden from them */
  const checkParental = (ctx: Ctx, kind: string, id: string) => {
    const p = s.parental
    const v = viewer(ctx)
    const key = unlockKey(ctx)
    const notForKids = () => new HttpError(403, "This isn't available on a kids profile.", 'kids')
    if (kind === 'live' || kind === 'catchup') {
      const ch = s.queries.channel(id)
      if (!ch) return
      if (v.kids && ADULT.test(ch.group)) throw notForKids()
      p.requireUnlocked(p.channelLocked(ch), key, ch.name)
    } else if (kind === 'movie') {
      const m = s.queries.movie(id)
      if (!m) return
      if (!s.queries.kidsOk(v, m)) throw notForKids()
      p.requireUnlocked(p.vodLocked('movie', m), key, m.name)
    } else if (kind === 'episode') {
      const e = s.queries.episode(id)
      const x = e && s.queries.series(e.seriesKey)
      if (!x) return
      if (!s.queries.kidsOk(v, x)) throw notForKids()
      p.requireUnlocked(p.vodLocked('series', x), key, x.name)
    } else if (kind === 'recording') {
      const rec = s.recorder.get(id)
      // (the channel may be gone by now: a lock on it holds for what was recorded there all the same)
      const ch = rec?.channelId ? s.queries.channel(rec.channelId) ?? channelOf(rec) : undefined
      if (ch) {
        if (v.kids && ADULT.test(ch.group)) throw notForKids()
        p.requireUnlocked(p.channelLocked(ch), key, rec!.title)
      }
    }
  }
  /** What somebody recorded or booked is theirs: anybody else but an admin leaves it alone */
  const theirOwn = (ctx: Ctx, owner: string | undefined, what: string) => {
    if (owner && owner !== me(ctx).id && !isAdmin(ctx)) {
      throw new HttpError(403, `Only the person who set this up (or an admin) can ${what}.`)
    }
  }
  return {
    r, app, s, me, isAdmin, theirOwn, viewer, unlockKey, pinTries, secure, setSession, client, local, fromHome,
    maySet, mayRead, asking, fromAway, readsPublic, found, checkParental,
  }
}

export type Api = ReturnType<typeof makeApi>

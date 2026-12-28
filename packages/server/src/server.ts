// Starts the broadcastr server: database, services, HTTP. Used by the CLI (main.ts) and embedded
// by the desktop app.

import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { SystemStats } from './net/system'
import { running as ffRunning, initFfmpeg, killAll, setFfLog } from './stream/ffmpeg'
import { chipReads } from './stream/chip'
import http from 'node:http'
import dgram from 'node:dgram'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { App, STOPPED, VERSION } from './app'
import { DEFAULT_PORT, type ServerOptions, type ServerSettings } from './config'
import { makeCtx, sendError, HttpError, logFault, setHttpErrorLog } from './http/router'
import { staticFiles } from './http/static'
import { forOtherPlayer } from './http/auth'
import { setTrustedProxies, setOwnDomain } from './http/whoAsks'
import { Remote } from './remote/remote'
import { Catalog } from './data/catalog'
import { withoutLogin } from './data/mask'
import { Parental } from './data/parental'
import { Joins } from './data/joins'
import { Looks } from './data/looks'
import { Lineup } from './data/lineup'
import { setTidy } from './db/rows'
import { GuideShifts } from './data/guideShift'
import { Kinds } from './data/kinds'
import { ProgrammesOnTv } from './data/onTv'
import { MyGroups } from './data/myGroups'
import { Picks } from './data/picks'
import { ForYou } from './data/forYou'
import { NewEpisodes } from './data/newEpisodes'
import { Queries } from './data/queries'
import { UserData } from './data/userdata'
import { Meta } from './data/meta'
import { tmdbKey, tmdbOn } from './data/tmdbKey'
import { Sports } from './data/sports'
import { Tuners } from './stream/tuners'
import { Vod } from './stream/vod'
import { forgetAllKept, keepFilmsIn } from './stream/filmKept'
import { Recorder } from './record/recorder'
import { ArchiveCopies } from './record/archive'
import { Scheduler } from './record/scheduler'
import { MediaLibrary } from './library/library'
import { MediaServers } from './library/servers'
import { Images } from './http/images'
import { Skips } from './stream/skips'
import { Notifier } from './data/notify'
import { Updates } from './data/updates'
import { Devices, agentName } from './data/devices'
import { SignIns } from './data/signIns'
import { PlayLog } from './data/playLog'
import { Remotes } from './data/remotes'
import { Backups } from './backup/backups'
import { HlsSessions } from './stream/hls'
import { routes } from './api/routes'
import { Outputs } from './api/outputs'
import { lanAddresses } from './net/lan'

export interface RunningServer {
  url: string
  port: number
  host: string
  app: App
  close: () => Promise<void>
  /** Listen on a different address (desktop: "let other devices connect") */
  rebind: (host: string) => Promise<void>
  /** What's going on right now (the desktop app keeps the computer awake while recording) */
  activity: () => { tuners: number, viewers: number, recordings: number }
}

/** Apps on the local network find servers by broadcasting this on UDP DISCOVERY_PORT. */
const DISCOVERY_PORT = 7709
const DISCOVERY_HELLO = 'broadcastr?'

/** How long (ms) somebody who isn't signed in may take to send what they send: a sign-in, and nothing larger */
const SEND_WITHIN = 15_000
/** Of a recording as it is, or of catch-up, players ask for a piece at a time: still watched this long after one */
const BETWEEN_PIECES = 15_000
/** What is sent as it is, and is in neither the open channels nor the films (`activity`) */
const AS_IT_IS = /^\/api\/(recordings\/[^/]+\/file|proxy)$/

const DATA_CSP = "default-src 'none'; sandbox"

const here = () => { try { return dirname(fileURLToPath(import.meta.url)) } catch { return process.cwd() } }

/**
 * Does a request come from a page of this server? An Origin that is no address ("null": a page in a sandbox, or
 * opened from a file) is somebody else's.
 */
const sameSite = (origin: string, host: string | undefined) => {
  try { return new URL(origin).host === host } catch { return false }
}

/** The ffmpeg broadcastr ships (npm run ffmpeg): beside the server in the Docker image, in vendor/ in a checkout */
function shippedFfmpeg (): string | undefined {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  return [
    join(here(), 'ffmpeg', name),
    join(here(), '..', '..', '..', 'vendor', 'ffmpeg', name),
  ].find((p) => existsSync(p))
}

function defaultWebDir () {
  const candidates = [
    join(here(), 'web'),
    join(here(), '..', '..', 'web', 'dist'),
    join(process.cwd(), 'packages', 'web', 'dist'),
  ]
  return candidates.find((d) => existsSync(join(d, 'index.html'))) ?? candidates[0]
}

export async function startServer (opts: ServerOptions = {}): Promise<RunningServer> {
  const app = new App(opts)
  // A fault nobody caught belongs in the log people can look at, not only in the terminal. (The program that started
  // this server decides whether to go on: main.ts, the desktop app's server-host.ts.)
  const unexpected = (e: unknown) => app.log('error', `unexpected: ${e instanceof Error ? e.stack ?? e.message : e}`)
  process.on('uncaughtExceptionMonitor', unexpected)
  process.on('unhandledRejection', unexpected)
  setFfLog((level, msg) => app.log(level, msg))
  setHttpErrorLog((msg) => app.log('error', 'request failed: ' + msg))
  const findFfmpeg = () => {
    const bundled = opts.bundledFfmpeg ?? shippedFfmpeg()
    const ffi = initFfmpeg({ ffmpeg: opts.ffmpeg, ffprobe: opts.ffprobe, bundled, configured: app.settings.ffmpegPath })
    if (!ffi.ok) {
      app.log(
        'warn',
        `ffmpeg not found (tried ${ffi.tried.map((t) => `${t.path}: ${t.error}`).join('; ')}). Audio conversion, transcoding and recording need it.`
      )
      return ffi
    }
    const whose = ffi.ffmpeg === bundled ? 'the one broadcastr ships' : ffi.ffmpeg
    app.log('info', `ffmpeg ${ffi.version} (${whose})${ffi.probeOk ? '' : ', but ffprobe was not found'}`)
    // Ours is there but another one plays: say why, as it changes what plays smoothly
    const ours = bundled && ffi.tried.find((t) => t.path === bundled)
    if (ours) app.log('warn', `the ffmpeg broadcastr ships did not run (${ours.error}), so ${ffi.ffmpeg} is used`)
    else if (bundled && ffi.ffmpeg !== bundled) {
      app.log('info', `using ${ffi.ffmpeg} as chosen, not the ffmpeg broadcastr ships`)
    }
    return ffi
  }
  // What the chosen graphics chip can decode is tried out now, so that it is known when somebody presses Play
  const tryChip = async (again = false) => {
    const chip = chipReads(app.settings, again)
    if (chip.done) return
    await chip.ready
    const names = [...chip.reads].map((c) => (c === 'h264' ? 'H.264' : c.toUpperCase())).join(' and ')
    if (chip.done) {
      app.log('info', names ? `the graphics chip decodes ${names}` : 'the graphics chip only encodes: the processor decodes')
    }
  }
  findFfmpeg()
  void tryChip()
  // Another graphics chip is chosen, or none: what is being converted right now carries on with it. Not before it is
  // known what the chip reads, and not for every choice passed on the way to the one that is meant.
  const converter = (s: ServerSettings) => s.hwaccel + (s.hwaccel === 'vaapi' ? ' ' + s.vaapiDevice : '')
  let convertsWith = converter(app.settings)
  const carryOn = async () => {
    const chosen = converter(app.settings)
    await Promise.all([tryChip(), new Promise((r) => setTimeout(r, 1000))])
    if (chosen === convertsWith || chosen !== converter(app.settings)) return
    convertsWith = chosen
    // (films can't change over by themselves: their players ask again from where they are)
    tuners.convertAnew()
    app.events.send({ type: 'converter' })
  }
  app.onSettings((s, before) => {
    if (s.ffmpegPath !== before.ffmpegPath) findFfmpeg()
    void carryOn()
  })
  app.recheckFfmpeg = () => { findFfmpeg(); void tryChip(true) }

  // First run of the desktop app: its owner becomes the admin (no password, they can add one later)
  if (!app.auth.hasUsers && opts.ownerName) await app.auth.createUser(opts.ownerName, 'admin')

  const workerFile = join(here(), 'import-worker.mjs')
  const catalog = new Catalog(app, workerFile)
  const joins = new Joins(app)
  // How the lists are made was each profile's choice and is the server's now: once, what the first admin had
  // chosen becomes it (the rest of what was theirs moved with the database: db/schema.ts)
  if (!app.db.kvGet<boolean>('lineupIsServers')) {
    const admin = app.db.get<{ prefs: string | null }>(
      "SELECT prefs FROM users WHERE role = 'admin' ORDER BY created, rowid LIMIT 1"
    )
    let had: Partial<Pick<ServerSettings, 'combineVariants' | 'qualityPref' | 'hideNoGuide'>> = {}
    try { had = admin?.prefs ? JSON.parse(admin.prefs) : {} } catch { /* nothing chosen */ }
    app.updateSettings({
      ...(typeof had.combineVariants === 'boolean' ? { combineVariants: had.combineVariants } : {}),
      ...(had.qualityPref === 'best' || had.qualityPref === 'hd' || had.qualityPref === 'low'
        ? { qualityPref: had.qualityPref }
        : {}),
      ...(typeof had.hideNoGuide === 'boolean' ? { hideNoGuide: had.hideNoGuide } : {}),
    })
    app.db.kvSet('lineupIsServers', true)
  }
  // (before any channel is made: they are shown without their provider's tag where that is asked for)
  setTidy(app.settings.tidyNames)
  setTrustedProxies(app.settings.trustedProxies)
  setOwnDomain(app.settings.remoteDomain)
  app.onSettings((s, before) => {
    if (s.trustedProxies !== before.trustedProxies) setTrustedProxies(s.trustedProxies)
    if (s.remoteDomain !== before.remoteDomain) setOwnDomain(s.remoteDomain)
    if (s.groupTags !== before.groupTags) app.changed(['groups'])
    // (how the lists are made is the server's, and every list is made of it)
    const lists = ['combineVariants', 'qualityPref', 'hideNoGuide'] as const
    if (lists.some((k) => s[k] !== before[k])) app.changed(['channels', 'movies', 'series', 'chanPrefs'])
    if (s.tidyNames === before.tidyNames) return
    setTidy(s.tidyNames)
    app.changed(['channels'])
  })
  const looks = new Looks(app)
  catalog.afterContent.add(() => looks.read())
  const shifts = new GuideShifts(app)
  shifts.reading = (guideId) => !!catalog.imports['epg:' + guideId]
  const lineup = new Lineup(app)
  const queries = new Queries(app, catalog, joins, lineup)
  queries.shifts = shifts
  const parental = new Parental(app, joins)
  queries.parental = parental
  const userdata = new UserData(app, queries)
  const meta = new Meta(app, queries)
  const picks = new Picks(app, meta)
  queries.picked = (kind, list) => picks.here(kind, new Set(catalog.enabledIds()), list)
  queries.titlesFirst = () => meta.titlesFirst(new Set(catalog.enabledIds()))
  queries.pickLists = (kind) => picks.names(kind)
  const myGroups = new MyGroups(app)
  const kinds = new Kinds(app, meta)
  const onTv = new ProgrammesOnTv(meta)
  catalog.afterEpg.add(() => kinds.soon())
  kinds.soon(3 * 60_000)
  const sports = new Sports(app, queries)
  sports.readingGuide = () => Object.keys(catalog.imports).some((k) => k.startsWith('epg:'))
  const tuners = new Tuners(app)
  // (what is read of a provider's film while it plays stays on the disk for the evening: stream/filmKept.ts)
  if (!keepFilmsIn(join(app.paths.tmp, 'films'), () => app.settings.keepFilms)) {
    app.log('info', "what is read of a provider's film is not kept while it plays: this disk has no files with holes")
  }
  const vod = new Vod(app, queries)
  vod.onAppPlay = (userId, play, seconds) => userdata.appPlay(userId, play, seconds)
  const hls = new HlsSessions(app)
  vod.hls = hls
  app.limiter.onNote = (sourceId, what) => app.log('info', `${app.source(sourceId)?.name ?? 'the provider'} ${what}`)
  tuners.films = { watched: (sourceId) => vod.watched(sourceId), end: (w, why) => vod.endWatched(w, why) }
  tuners.freeQuiet = (except) => hls.endQuiet(6000, except)
  vod.roomToConvert = (promised) => tuners.roomToConvert(promised)
  vod.promiseOver = (promised) => tuners.conversionBegan(promised)
  const notifier = app.phone = new Notifier(app)
  const recorder = new Recorder(app, tuners)
  const archive = new ArchiveCopies(app, recorder)
  tuners.yielding.push(vod.films.quietFilms, vod.ahead, archive)
  const scheduler = new Scheduler(app, queries, recorder, tuners, archive)
  scheduler.rules.allowed = (ch, userId) =>
    !(parental.pinSet && parental.channelLocked(ch))
    && !(userId && app.auth.user(userId)?.kids && ADULT.test(ch.group))
  vod.ahead.recordsSoon = (sourceId) => scheduler.recordsSoon(sourceId, Date.now())
  const library = new MediaLibrary(app, catalog)
  // (a scan looks into files one at a time while the disk is wanted for something that plays)
  library.busy = () => tuners.all().length > 0 || vod.sessions.size > 0 || recorder.activeAll().length > 0
  const servers = new MediaServers(app)
  vod.skipFinder = new Skips(app, servers)
  vod.mediaServers = servers
  library.extraVirtual = () => servers.virtualSources()
  const newEpisodes = new NewEpisodes(app, queries, userdata)
  const forYou = new ForYou(app, meta, queries, () => catalog.enabledIds())
  queries.newEpisodes = (userId) => newEpisodes.newFor(userId)
  catalog.afterContent.add(() => newEpisodes.soon())
  servers.afterSync = () => newEpisodes.soon()
  catalog.afterEpg.add(() => scheduler.guideRead())
  shifts.afterShift.add(() => scheduler.guideRead())
  const images = new Images(app)
  // Your own media gets its metadata and artwork once and keeps it (Plex-style); playlists reuse it
  meta.pin = (u) => images.pin(u)
  library.onNamed = (sid, kind, name) => { parental.renamed(sid, kind, name) }
  library.afterScan = (sid, fresh) => {
    newEpisodes.soon()
    meta.queueLibrary(sid, fresh)
  }
  const queueAllLibraries = () => { for (const l of library.list()) meta.queueLibrary('lib:' + l.id) }
  const later = [setTimeout(queueAllLibraries, 20_000)]
  // What is too old to keep goes just before that, and once a day; what is gone of a library is asked for again
  const forgetOld = async () => {
    const gone = meta.forgetOld() + await images.forgetOld()
    if (gone) queueAllLibraries()
  }
  later.push(setTimeout(() => void forgetOld(), 15_000), setInterval(() => void forgetOld(), 24 * 3600_000))
  for (const t of later) t.unref()
  app.onSettings((st, before) => {
    if (tmdbOn(st) && (!tmdbOn(before) || tmdbKey(st) !== tmdbKey(before))) { queueAllLibraries(); kinds.soon() }
  })
  const devices = new Devices(app)
  app.signIns = new SignIns(app, agentName)
  const playLog = new PlayLog(app)
  devices.watching = () => [
    ...tuners.onDevices(),
    ...[...vod.sessions.values()].filter((x) => x.open > 0).map((x) => ({
      device: x.device,
      title: x.title,
      how: x.mode,
    })),
  ]
  const remotes = new Remotes(app, devices)
  vod.films.leaderOf = (device) => remotes.leaderOf(device)
  vod.films.others = (device) => remotes.others(device)
  vod.films.opening = (leader, id) => remotes.opening(leader, id)
  const outputs = new Outputs(app, { devices, queries, userdata, tuners, vod, meta, parental })
  const system = new SystemStats({
    ffmpegPids: () => [...ffRunning.values()].map((j) => j.pid).filter((p): p is number => !!p),
    appIn: () => tuners.info().filter((t) => t.profile === 'original').reduce((n, t) => n + (t.bitrate || 0), 0),
    disks: () => [{ label: 'Recordings', path: recorder.dir }, { label: 'Server data', path: app.paths.data }],
  }).start()
  notifier.disks = () => system.drives()
  const backups = new Backups(app, join(here(), 'backup-worker.mjs'))
  backups.quiet = () => !tuners.all().length && !vod.sessions.size && !recorder.activeAll().length && !ffRunning.size
    && !Object.keys(catalog.imports).length && !library.scanning.size && !servers.syncing.size
  const updates = new Updates(app)
  const remoteRef: { now?: Remote } = {}
  const router = routes(app, {
    catalog, queries, userdata, meta, onTv, sports, tuners, vod, recorder, scheduler, library, servers,
    images, outputs, parental, joins, looks, lineup, shifts, myGroups, hls, system, devices, playLog, remotes,
    backups, notifier, updates, newEpisodes, forYou, remote: remoteRef,
  })

  const webDir = resolve(opts.webDir || defaultWebDir())
  if (!existsSync(join(webDir, 'index.html'))) {
    app.log('warn', `web client not found at ${webDir} (build it with: npm run build -w @broadcastr/web)`)
  }

  // Which build of the web client is being served: a page that has been open since before an update
  // finds out it is an old one (each build has a number, which the page asks for its files with)
  app.webBuild = () => {
    try {
      return /app\.js\?v=(\w+)/.exec(readFileSync(join(webDir, 'index.html'), 'utf8'))?.[1]
    } catch {
      return undefined
    }
  }

  const serveStatic = staticFiles(webDir)

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    // Nothing a request does may take the server down (a malformed address used to)
    handle(req, res).catch((e) => {
      const path = withoutLogin(req.url?.split('?')[0] ?? '')
      logFault(`${req.method} ${path}`, e)
      try {
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain' })
        res.end('Bad request')
      } catch { /* gone */ }
    })
  }
  const server = http.createServer(onRequest)
  /** A request that is never finished would hold its connection for ever: there is no other limit (long uploads) */
  const mustEnd = (req: http.IncomingMessage) => {
    if (req.complete || !(req.headers['content-length'] || req.headers['transfer-encoding'])) return
    const timer = setTimeout(() => { if (!req.complete) req.destroy() }, SEND_WITHIN)
    timer.unref()
    req.once('close', () => clearTimeout(timer))
  }
  /** Who is sent a recording or catch-up: how many requests they have open, and when the last one ended */
  const sentAsIs = new Map<string, { open: number, ended: number }>()
  const noteSent = (who: string, res: http.ServerResponse) => {
    if (res.destroyed) return
    const x = sentAsIs.get(who) ?? { open: 0, ended: 0 }
    sentAsIs.set(who, x)
    x.open++
    res.once('close', () => { x.open--; x.ended = Date.now() })
  }
  const watchingAsIs = () => {
    for (const [who, x] of sentAsIs) if (!x.open && Date.now() - x.ended > BETWEEN_PIECES) sentAsIs.delete(who)
    return sentAsIs.size
  }
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (!URL.canParse(req.url || '/', 'http://localhost')) {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' })
      res.end('Bad request')
      return
    }
    const url = new URL(req.url || '/', 'http://localhost')
    // Everything except the web client's own files is data, and much of it is passed on from
    // providers and guides. None of it may ever run as a page of this site (a provider answering
    // with HTML or an SVG where a picture or a video segment was expected), so it is all sandboxed.
    // Players, <img> and fetch() are unaffected; only opening such an answer as a page is.
    res.setHeader('content-security-policy', DATA_CSP)
    res.setHeader('x-content-type-options', 'nosniff')
    // Over our own https (remote access), a browser is told to never ask this name in the clear again
    if ((req.socket as { encrypted?: boolean }).encrypted) {
      res.setHeader('strict-transport-security', 'max-age=15552000')
    }
    // Xtream Codes API, HDHomeRun and playlists for other apps
    if (!url.pathname.startsWith('/api/')) mustEnd(req)
    if (!url.pathname.startsWith('/api/') && outputs.handle(req, res, url)) return
    if (!url.pathname.startsWith('/api/')) {
      res.removeHeader('content-security-policy')
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url)
      res.writeHead(405); res.end(); return
    }
    const ctx = makeCtx(req, res, url)
    try {
      const m = router.match(req.method || 'GET', url.pathname)
      if (!m) {
        mustEnd(req)
        throw new HttpError(404, 'Not found')
      }
      ctx.params = m.params
      app.auth.authenticate(ctx)
      if (!ctx.user) mustEnd(req)
      // (from outside, a link for another player opens no more than the playlist it came from would)
      const off = ctx.outside && forOtherPlayer(ctx) ? outputs.off('streams', ctx) : undefined
      if (off) throw off
      devices.follow(ctx)
      if (m.route.auth !== 'none' && !ctx.user) throw new HttpError(401, 'Please sign in.', 'auth')
      if (m.route.auth === 'admin' && ctx.user?.role !== 'admin') throw new HttpError(403, 'Only an admin can do that.')
      // Cross-site requests can't use the session cookie to change things
      const origin = req.headers.origin
      if (origin && req.method !== 'GET' && req.method !== 'HEAD' && !sameSite(origin, req.headers.host)) {
        throw new HttpError(403, 'Cross-site request refused')
      }
      if (AS_IT_IS.test(url.pathname)) noteSent(`${ctx.user?.id}:${ctx.device ?? ctx.ip}`, res)
      await m.route.handler(ctx)
    } catch (e) {
      sendError(ctx, e)
    }
  }
  server.keepAliveTimeout = 65_000
  // (how long a request may take to arrive, an upload included; what is sent for hours isn't touched by it)
  server.requestTimeout = 3600_000

  let host = opts.host ?? (app.settings.allowRemote ? '0.0.0.0' : '127.0.0.1')
  const port = opts.port ?? Number(process.env.BROADCASTR_PORT || DEFAULT_PORT)
  const listen = (h: string) => new Promise<void>((resolveListen, reject) => {
    const onErr = (e: NodeJS.ErrnoException) => {
      server.off('listening', onOk)
      reject(
        e.code === 'EADDRINUSE'
          ? new Error(`Port ${port} is already in use. Is broadcastr already running? Use --port to pick another.`)
          : e
      )
    }
    const onOk = () => { server.off('error', onErr); resolveListen() }
    server.once('error', onErr)
    server.once('listening', onOk)
    server.listen(port, h)
  })
  await listen(host)
  const actualPort = (server.address() as { port: number }).port
  app.log(
    'info',
    `broadcastr ${VERSION} listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}  (data: ${app.paths.data})`
  )
  if (host === '0.0.0.0') {
    for (const ip of lanAddresses()) app.log('info', `  on your network: http://${ip}:${actualPort}`)
  }

  // Answer "is there a broadcastr server here?" from apps on the network while other devices may connect
  let udp: dgram.Socket | null = null
  const discovery = (on: boolean) => {
    if (!on) {
      udp?.close()
      udp = null
      return
    }
    if (udp) return
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    sock.on('error', (e) => {
      app.log('warn', `network discovery off: ${e.message}`)
      try { sock.close() } catch {}
      if (udp === sock) udp = null
    })
    sock.on('message', (msg, rinfo) => {
      if (msg.toString().trim() !== DISCOVERY_HELLO) return
      const reply = JSON.stringify({
        broadcastr: VERSION,
        name: os.hostname(),
        port: actualPort,
        needsSetup: !app.auth.hasUsers,
      })
      sock.send(reply, rinfo.port, rinfo.address)
    })
    sock.bind(DISCOVERY_PORT)
    udp = sock
  }
  discovery(host === '0.0.0.0')
  // HDHomeRun discovery while the tuner is on and other devices may connect
  outputs.mainPort = actualPort
  outputs.hdhr.begin().catch((e) => app.log('warn', `numbers for the tuner's channels: ${(e as Error).message}`))
  const hdhrDiscovery = () => outputs.hdhr.discovery(!!app.settings.hdhrEnabled && host === '0.0.0.0', actualPort)
  hdhrDiscovery()
  app.onSettings((st, before) => {
    if (st.hdhrEnabled !== before.hdhrEnabled || st.allowRemote !== before.allowRemote) setTimeout(hdhrDiscovery, 500)
  })

  // Desktop app: "let other devices connect" switches between localhost only and the whole network
  if (opts.host === undefined) {
    app.onSettings((s, before) => {
      if (s.allowRemote === before.allowRemote) return
      const h = s.allowRemote ? '0.0.0.0' : '127.0.0.1'
      rebind(h).then(() => {
        discovery(h === '0.0.0.0')
        app.log(
          'info',
          s.allowRemote
            ? `other devices can connect: ${lanAddresses().map((ip) => `http://${ip}:${actualPort}`).join(', ')}`
            : 'only this computer can connect now'
        )
      })
        .catch((e) => app.log('error', `couldn't change who can connect: ${e instanceof Error ? e.message : e}`))
    })
  }

  // Reachable from outside the home, if an admin turned that on
  const remote = remoteRef.now = new Remote(app, { mainPort: actualPort, onRequest }).start()

  const close = async () => {
    app.log('info', STOPPED)
    await remote.stop()
    process.off('uncaughtExceptionMonitor', unexpected)
    process.off('unhandledRejection', unexpected)
    // (a server that starts again in this program would find the last one's database closed)
    for (const t of later) clearTimeout(t)
    discovery(false)
    outputs.hdhr.discovery(false, 0)
    updates.close()
    newEpisodes.close()
    kinds.close()
    notifier.close()
    backups.close()
    remotes.close()
    devices.close()
    system.stop()
    scheduler.close()
    archive.close()
    recorder.stopAll()
    tuners.closeAll()
    hls.close()
    killAll()
    forgetAllKept()
    catalog.close()
    library.close()
    servers.close()
    app.events.close()
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.() })
    app.db.close()
  }

  const { onRestart } = opts
  if (onRestart) {
    let going = false
    // (a moment later, so that whoever asked gets an answer)
    app.restart = () => {
      if (going) return
      going = true
      setTimeout(() => { void close().catch((e) => app.log('error', `closing: ${e}`)).then(onRestart) }, 400)
    }
  }

  async function rebind (h: string) {
    if (h === host) return
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.() })
    host = h
    await listen(h)
  }

  const activity = () => {
    const ts = tuners.info()
    return {
      tuners: ts.length,
      viewers: ts.reduce((n, t) => n + (t.viewers || 0), 0) + vod.sessions.size + watchingAsIs(),
      recordings: recorder.activeAll().length,
    }
  }

  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    port: actualPort,
    host,
    app,
    close,
    rebind,
    activity,
  }
}

export { lanAddresses }

export { VERSION }

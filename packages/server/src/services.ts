// Everything the server is made of, made and tied together: what each part has to know of the others is said here, so
// that none of them has to ask for more than it uses.

import { join } from 'node:path'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import type { App } from './app'
import { Outputs } from './api/outputs'
import { Casts } from './cast/casts'
import { Backups } from './backup/backups'
import { Catalog } from './data/catalog'
import { Devices, agentName } from './data/devices'
import { ForYou } from './data/forYou'
import { GuideShifts } from './data/guideShift'
import { Joins } from './data/joins'
import { Kinds } from './data/kinds'
import { Lineup, takeAdminsLists } from './data/lineup'
import { Looks } from './data/looks'
import { Meta } from './data/meta'
import { SearchTmdb } from './data/searchTmdb'
import { MyGroups } from './data/myGroups'
import { NewEpisodes } from './data/newEpisodes'
import { Notifier } from './data/notify'
import { ProgrammesOnTv } from './data/onTv'
import { Parental } from './data/parental'
import { Picks } from './data/picks'
import { PlayLog } from './data/playLog'
import { Queries } from './data/queries'
import { Remotes } from './data/remotes'
import { SignIns } from './data/signIns'
import { Sports } from './data/sports'
import { tmdbKey, tmdbOn } from './data/tmdbKey'
import { Updates } from './data/updates'
import { UserData } from './data/userdata'
import { setTidy } from './db/rows'
import { Images } from './http/images'
import { setTrustedProxies, setOwnDomain } from './http/whoAsks'
import { MediaLibrary } from './library/library'
import { MediaServers } from './library/servers'
import { SystemStats } from './net/system'
import { ArchiveCopies } from './record/archive'
import { Recorder } from './record/recorder'
import { Scheduler } from './record/scheduler'
import type { Remote } from './remote/remote'
import { running as ffRunning, killAll } from './stream/ffmpeg'
import { forgetAllKept, keepFilmsIn } from './stream/filmKept'
import { HlsSessions } from './stream/hls'
import { Skips } from './stream/skips'
import { Tuners } from './stream/tuners'
import { Vod } from './stream/vod'

/** `here`: the folder the server runs from, where its workers are */
export function startServices (app: App, here: string) {
  const catalog = new Catalog(app, join(here, 'import-worker.mjs'))
  const joins = new Joins(app)
  takeAdminsLists(app)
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
  queries.managed.shifts = shifts
  const parental = new Parental(app, joins)
  queries.parental = parental
  const userdata = new UserData(app, queries)
  const meta = new Meta(app, queries)
  queries.names.tmdb = { search: new SearchTmdb(meta), meta }
  const picks = new Picks(app, meta)
  queries.discover.here = (kind, list) => picks.here(kind, new Set(catalog.enabledIds()), list)
  queries.titlesFirst = () => meta.here.titlesFirst(new Set(catalog.enabledIds()))
  queries.discover.lists = (kind) => picks.names(kind)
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
  const { watching } = vod
  watching.onAppPlay = (userId, play, seconds) => userdata.appPlay(userId, play, seconds)
  const hls = new HlsSessions(app)
  vod.hls = hls
  app.limiter.onNote = (sourceId, what) => app.log('info', `${app.source(sourceId)?.name ?? 'the provider'} ${what}`)
  tuners.films = { watched: (sourceId) => watching.watched(sourceId), end: (w, why) => watching.endWatched(w, why) }
  tuners.freeQuiet = (except) => hls.endQuiet(6000, except)
  vod.plans.roomToConvert = (promised) => tuners.roomToConvert(promised)
  vod.plans.promiseOver = (promised) => tuners.conversionBegan(promised)
  const notifier = app.phone = new Notifier(app)
  const recorder = new Recorder(app, tuners)
  const archive = new ArchiveCopies(app, recorder)
  tuners.yielding.push(vod.films.quietFilms, vod.looks.ahead, archive)
  const scheduler = new Scheduler(app, queries, recorder, tuners, archive)
  scheduler.rules.allowed = (ch, userId) =>
    !(parental.pinSet && parental.channelLocked(ch))
    && !(userId && app.auth.user(userId)?.kids && ADULT.test(ch.group))
  vod.looks.ahead.recordsSoon = (sourceId) => scheduler.recordsSoon(sourceId, Date.now())
  const library = new MediaLibrary(app, catalog)
  // (a scan looks into files one at a time while the disk is wanted for something that plays)
  library.busy = () => tuners.all().length > 0 || watching.all.size > 0 || recorder.activeAll().length > 0
  const servers = new MediaServers(app)
  vod.skipFinder = new Skips(app, servers)
  vod.looks.mediaServers = servers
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
    ...[...watching.all.values()].filter((x) => x.open > 0).map((x) => ({
      device: x.device,
      title: x.title,
      how: x.mode,
    })),
  ]
  const casts = new Casts(app)
  casts.watched = (userId, play, seconds) => userdata.appPlay(userId, play, seconds)
  const remotes = new Remotes(app, devices, casts)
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
  const backups = new Backups(app, join(here, 'backup-worker.mjs'))
  backups.quiet = () => !tuners.all().length && !watching.all.size && !recorder.activeAll().length && !ffRunning.size
    && !Object.keys(catalog.imports).length && !library.scanning.size && !servers.syncing.size
  const updates = new Updates(app)
  /** (made once the server listens) */
  const remote: { now?: Remote } = {}

  const close = () => {
    // (a server that starts again in this program would find the last one's database closed)
    for (const t of later) clearTimeout(t)
    updates.close()
    newEpisodes.close()
    kinds.close()
    notifier.close()
    backups.close()
    casts.close()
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
  }

  return {
    catalog, queries, userdata, meta, onTv, sports, tuners, vod, recorder, scheduler, library, servers,
    images, outputs, parental, joins, looks, lineup, shifts, myGroups, hls, system, devices, playLog, remotes, casts,
    backups, notifier, updates, newEpisodes, forYou, remote, close,
  }
}

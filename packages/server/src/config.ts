// Where the server keeps its data, and the settings an admin can change at runtime.

import { mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'

export interface ServerOptions {
  /** Folder for the database, timeshift buffers, image cache (default: OS app-data folder) */
  dataDir?: string
  /** Where recordings are written (default: <dataDir>/recordings) */
  recordingsDir?: string
  host?: string
  port?: number
  /** Built web client to serve (default: ../web/dist next to the server bundle) */
  webDir?: string
  /** ffmpeg / ffprobe binaries (default: bundled or on PATH) */
  ffmpeg?: string
  ffprobe?: string
  /** Where the ffmpeg broadcastr ships is (the desktop app's copy); used before an installed one */
  bundledFfmpeg?: string
  /** Desktop app: name for the first admin when the database is new */
  ownerName?: string
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void
  /** Starts the server again. Called after it has closed (restoring a backup needs that). */
  onRestart?: () => void
}

/** Admin settings, stored in the database. */
export interface ServerSettings {
  /** User-Agent sent to providers (many only accept player-like ones) */
  userAgent: string
  /** Minutes of live TV each tuner keeps on disk for pause/rewind */
  timeshiftMinutes: number
  /** Keep a tuner open this long after the last viewer leaves (quick channel flipping back) */
  tunerLingerSeconds: number
  recordPaddingMinutes: number
  /** Hours between automatic playlist / guide refreshes */
  refreshHours: number
  epgRefreshHours: number
  /** Convert Dolby / DTS audio browsers can't play: auto (when found), always, off */
  audioFix: 'auto' | 'always' | 'off'
  /** Hardware video encoding for transcodes */
  hwaccel: 'none' | 'vaapi' | 'nvenc' | 'qsv' | 'videotoolbox' | 'amf'
  vaapiDevice: string
  /** Transcodes allowed at once (0 = no limit) */
  maxTranscodes: number
  /** Channels are shown without the tag their provider put in front of their names ("US| …": core tidyName.ts) */
  /** The HD, FHD and SD streams of a channel, and the same title from several sources, are listed once */
  combineVariants: boolean
  /** Which of them plays first: best quality, HD (skip 4K), or lowest */
  qualityPref: 'best' | 'hd' | 'low'
  /** Channels no guide has anything for are left out of the lists */
  hideNoGuide: boolean
  tidyNames: boolean
  /** Groups a provider tagged alike ("US| NEWS", "US| SPORTS") are listed together under their tag */
  groupTags: boolean
  /** What is read of a provider's film stays on the disk while it plays (stream/filmKept.ts) */
  keepFilms: boolean
  /** Allow sources on the local network (e.g. a Tvheadend box) */
  allowLan: boolean
  /** When a recording needs a provider connection and none is free, stop a viewer-only stream */
  recordingsPreempt: boolean
  /** An admin's own key (blank = the one this copy came with, if any: data/tmdbKey.ts) */
  tmdbKey: string
  /** Ask TMDB for posters and details, if there is a key */
  tmdbEnabled: boolean
  tmdbApi: string
  sportsApi: string
  /** Days of guide data to keep ahead */
  guideDays: number
  /** Let other devices on the network connect (desktop app; standalone servers always listen) */
  allowRemote: boolean
  /** Recordings folder (blank = default) */
  recordingsDir: string
  /** ffmpeg to use (blank = find it automatically) */
  ffmpegPath: string
  /** Let IPTV apps sign in as if this were an Xtream Codes provider */
  outXtream: boolean
  /** Hand out the M3U playlist of your channels (and films) to other apps */
  outPlaylist: boolean
  /** Hand out the XMLTV guide to other apps */
  outGuide: boolean
  /** Pretend to be an HDHomeRun tuner (for Plex / Jellyfin / Emby live TV) */
  hdhrEnabled: boolean
  /** Tuners it says it has (how many channels Plex records at once) */
  hdhrTuners: number
  /** Make a backup every night */
  backups: boolean
  /** A second folder to keep the backups in, such as another drive (blank = none) */
  backupCopyDir: string
  /** The ntfy server notifications go through (blank = ntfy.sh) */
  notifyServer: string
  /** Ask GitHub once a day whether there is a newer broadcastr */
  updateCheck: boolean
  /** Reverse proxies whose word on who is asking is taken: addresses and networks (http/whoAsks.ts) */
  trustedProxies: string
  /** Other apps (IPTV apps, playlists, guides) may use this server from outside the home */
  outOutside: boolean
  /** An admin may reach into the server's computer (folders, backups, programs) from outside the home */
  adminOutside: boolean
  /**
   * Reachable from outside the home over https (remote/remote.ts): off, by a domain of the admin's own,
   * or by the home's bare address
   */
  remote: 'off' | 'domain' | 'ip'
  /** The name an admin's own domain gives this server (for `domain`) */
  remoteDomain: string
  /** The port on the internet's side */
  remotePort: number
  /** Ask the router to open it (UPnP, NAT-PMP); off: it is forwarded by hand */
  remoteOpenPort: boolean
  /** The certificate authority's ACME directory (blank = Let's Encrypt) */
  acmeApi: string
}

export const DEFAULT_SERVER_SETTINGS: ServerSettings = {
  userAgent: 'VLC/3.0.20 LibVLC/3.0.20',
  timeshiftMinutes: 60,
  tunerLingerSeconds: 20,
  recordPaddingMinutes: 2,
  refreshHours: 24,
  epgRefreshHours: 12,
  audioFix: 'auto',
  hwaccel: 'none',
  vaapiDevice: '/dev/dri/renderD128',
  maxTranscodes: 2,
  combineVariants: true,
  qualityPref: 'hd',
  hideNoGuide: false,
  tidyNames: false,
  groupTags: false,
  keepFilms: true,
  allowLan: true,
  recordingsPreempt: true,
  tmdbKey: '',
  tmdbEnabled: true,
  tmdbApi: '',
  sportsApi: '',
  guideDays: 8,
  allowRemote: false,
  recordingsDir: '',
  ffmpegPath: '',
  outXtream: true,
  outPlaylist: true,
  outGuide: true,
  hdhrEnabled: false,
  hdhrTuners: 4,
  backups: true,
  backupCopyDir: '',
  notifyServer: '',
  updateCheck: true,
  trustedProxies: '',
  outOutside: false,
  adminOutside: false,
  remote: 'off',
  remoteDomain: '',
  remotePort: 443,
  remoteOpenPort: true,
  acmeApi: '',
}

function defaultDataDir () {
  const env = process.env.BROADCASTR_DATA
  if (env) return resolve(env)
  const home = homedir()
  switch (platform()) {
    case 'win32': return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'broadcastr')
    case 'darwin': return join(home, 'Library', 'Application Support', 'broadcastr')
    default: return join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'broadcastr')
  }
}

export interface Paths {
  data: string
  db: string
  buffers: string
  cache: string
  images: string
  recordings: string
  backups: string
  tmp: string
}

export function makePaths (opts: ServerOptions): Paths {
  const data = resolve(opts.dataDir || defaultDataDir())
  const p: Paths = {
    data,
    db: join(data, 'broadcastr.db'),
    buffers: join(data, 'buffers'),
    cache: join(data, 'cache'),
    images: join(data, 'cache', 'images'),
    recordings: resolve(opts.recordingsDir || join(data, 'recordings')),
    backups: join(data, 'backups'),
    tmp: join(data, 'tmp'),
  }
  for (const dir of [p.data, p.buffers, p.cache, p.images, p.recordings, p.backups, p.tmp]) {
    mkdirSync(dir, { recursive: true })
  }
  return p
}

export const DEFAULT_PORT = 7700

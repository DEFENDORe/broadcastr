// Where the server keeps its data, and the settings an admin can change at runtime.

import { mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'
import type { ServerSettings } from '@broadcastr/core/serverSettings'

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
  cast: true,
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

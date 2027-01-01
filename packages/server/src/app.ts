// The server's shared state: database, settings, events, and the services built on them.
// Services get the App and talk to each other through it.

import { oldTunerNotice, rememberOldTuner } from './api/channelNumbers'
import { Tries } from './http/tries'
import { mkdirSync, existsSync, statSync, renameSync, appendFileSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import type { Source } from '@broadcastr/core/types'
import type { Db } from './db/sqlite'
import { openDatabase } from './backup/open'
import { DEFAULT_SERVER_SETTINGS, makePaths, type Paths, type ServerOptions } from './config'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import { Auth } from './http/auth'
import { EventBus } from './http/events'
import { ConnectionLimiter } from './net/limiter'
import { streamLimits, loginUrl } from '@broadcastr/core/lib/logins'
import { setUserAgent } from './net/fetch'
import type { Notifier } from './data/notify'
import type { SignIns } from './data/signIns'

export const VERSION = '0.6.0'

/** The log starts a new file beyond this (bytes); one old one is kept */
const LONGEST_LOG = 5 * 1024 * 1024
/** The last line of a server that was stopped as it should be: without it, it crashed or the computer went off */
export const STOPPED = 'broadcastr stopped'

/**
 * Of settings that came from a page, a backup file or the database: those there are, of the kind they have to be.
 * A word where a number belongs, or a User-Agent that can't be sent, would stop every request there is.
 */
function soundSettings (patch: Partial<ServerSettings> | undefined): Partial<ServerSettings> {
  const out: Record<string, unknown> = {}
  for (const [k, usual] of Object.entries(DEFAULT_SERVER_SETTINGS)) {
    const v = (patch as Record<string, unknown> | undefined)?.[k]
    if (typeof v !== typeof usual || (typeof v === 'number' && !Number.isFinite(v))) continue
    out[k] = k === 'userAgent' ? String(v).replace(/[^\x20-\x7e]/g, '').trim() || usual : v
  }
  return out as Partial<ServerSettings>
}

export type LogFn = (level: 'info' | 'warn' | 'error', msg: string) => void

export class App {
  readonly paths: Paths
  readonly db: Db
  readonly auth: Auth
  readonly events = new EventBus((token) => this.auth.signedIn(token))
  readonly limiter: ConnectionLimiter
  readonly log: LogFn
  readonly serverId: string
  /** Bumped per table on every change (cache keys) */
  readonly versions: Record<string, number> = {}
  private _settings: ServerSettings
  /** Recent log messages (newest last) */
  readonly logLines: { t: number, level: 'info' | 'warn' | 'error', msg: string }[] = []
  readonly logFile: string
  /** user|item pairs an admin just stopped: automatic reconnects (VLC, retries) are refused for a minute */
  private blocked = new Map<string, number>()
  private blockKey = (userId: string, item: string, device = '') => [userId, item, device].join('|')
  /** `device`: only there; somebody else on the same profile goes on watching it. None: on every device. */
  blockFor (userId: string, item: string, device?: string, ms = 60_000) {
    this.blocked.set(this.blockKey(userId, item, device), Date.now() + ms)
  }
  isBlocked (userId: string | undefined, item: string, device?: string) {
    if (!userId) return false
    return [this.blockKey(userId, item), this.blockKey(userId, item, device)].some((k) => {
      const until = this.blocked.get(k)
      if (!until) return false
      if (until > Date.now()) return true
      this.blocked.delete(k)
      return false
    })
  }
  /** A deliberate new play by the user lifts the block */
  unblock (userId: string, item: string, device?: string) {
    this.blocked.delete(this.blockKey(userId, item))
    this.blocked.delete(this.blockKey(userId, item, device))
  }
  /** Wrong passwords, and who has to wait for them (http/tries.ts) */
  readonly tries = new Tries()
  /** The same for other apps, which have a password of their own (api/xtream.ts) */
  tooManyFailures (ip: string) { return this.tries.appWaits(ip) }
  noteFailure (ip: string) { this.tries.appFailed(ip) }
  /** Looks for ffmpeg again (set by the server; used by the settings page) */
  recheckFfmpeg: () => unknown = () => undefined
  /** Closes the server and starts it again (undefined: whoever started it can't) */
  restart?: () => void
  /** Something about the start-up an admin should know: told to the first one who connects */
  notice?: { text: string, kind: 'info' | 'error', told?: () => void }
  /** Tells somebody on their phone, if they asked for that (set by the server: data/notify.ts) */
  phone?: Notifier
  /** Titles have another id now and took their numbers for other apps with them (set by api/outputs.ts) */
  onNumbersMoved: () => void = () => undefined
  /** Who signed in and who tried to (Activity → Sign-ins) */
  signIns?: SignIns
  /** The build of the web client being served (set by the server) */
  webBuild: () => string | undefined = () => undefined
  private settingsListeners = new Set<(s: ServerSettings, before: ServerSettings) => void>()

  constructor (readonly opts: ServerOptions) {
    this.paths = makePaths(opts)
    const out: LogFn = opts.log
      ?? ((level, msg) =>
        (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[${level}] ${msg}`))
    // Every message also goes to an in-memory list (Activity → Server log) and logs/server.log
    this.logFile = join(this.paths.data, 'logs', 'server.log')
    let logged = 0
    let broke = false
    try {
      mkdirSync(dirname(this.logFile), { recursive: true })
      if (existsSync(this.logFile)) logged = statSync(this.logFile).size
      const before = logged ? readFileSync(this.logFile, 'utf8') : ''
      // (one from before this was written down says nothing about it)
      broke = before.includes(STOPPED) && before.lastIndexOf(STOPPED) < before.lastIndexOf(' listening on ')
    } catch { /* logging must never stop the server */ }
    this.log = (level, msg) => {
      const entry = { t: Date.now(), level, msg }
      this.logLines.push(entry)
      if (this.logLines.length > 3000) this.logLines.splice(0, this.logLines.length - 2500)
      try {
        const line = `${new Date(entry.t).toISOString()} [${level}] ${msg}\n`
        // (also while it runs: a server may not be started again for months)
        if (logged > LONGEST_LOG) { renameSync(this.logFile, this.logFile + '.1'); logged = 0 }
        appendFileSync(this.logFile, line)
        logged += Buffer.byteLength(line)
      } catch { /* ignore */ }
      out(level, msg)
    }
    if (broke) this.log('warn', 'the server was not stopped the last time: it crashed, or the computer was switched off')
    const { db, notice } = openDatabase(this.paths, this.log)
    this.db = db
    rememberOldTuner(db)
    this.notice = notice ?? oldTunerNotice(db)
    this.auth = new Auth(this.db)
    this._settings = { ...DEFAULT_SERVER_SETTINGS, ...soundSettings(this.db.kvGet('serverSettings')) }
    setUserAgent(this._settings.userAgent)
    let id = this.db.kvGet<string>('serverId')
    if (!id) { id = Math.random().toString(36).slice(2, 10); this.db.kvSet('serverId', id) }
    this.serverId = id
    this.limiter = new ConnectionLimiter(
      (sid) => streamLimits(this.source(sid)),
      (sid, login, url) => loginUrl(url, this.source(sid), login),
    )
  }

  get settings (): ServerSettings { return this._settings }

  updateSettings (patch: Partial<ServerSettings>) {
    const before = this._settings
    this._settings = { ...before, ...soundSettings(patch) }
    this.db.kvSet('serverSettings', this._settings)
    setUserAgent(this._settings.userAgent)
    for (const l of this.settingsListeners) l(this._settings, before)
    this.changed(['serverSettings'])
    return this._settings
  }

  onSettings (fn: (s: ServerSettings, before: ServerSettings) => void) {
    this.settingsListeners.add(fn)
    return () => this.settingsListeners.delete(fn)
  }

  /** Tell clients (and local caches) that tables changed. */
  changed (tables: string[]) {
    for (const t of tables) this.versions[t] = (this.versions[t] || 0) + 1
    this.events.changed(tables)
  }

  v (...tables: string[]) { return tables.map((t) => this.versions[t] || 0).join('.') }

  // ---- Sources are needed everywhere (limits, stream URLs), so they're cached here.
  private sourceCache: Map<string, Source> | null = null
  sources (): Source[] {
    if (!this.sourceCache) this.sourceCache = new Map(this.db.docs<Source>('sources').all().map((s) => [s.id, s]))
    return [...this.sourceCache.values()]
  }
  source (id: string): Source | undefined { this.sources(); return this.sourceCache!.get(id) }
  invalidateSources () { this.sourceCache = null }

  toast (text: string, kind: 'info' | 'error' = 'info', userId?: string | null) {
    this.events.send({ type: 'toast', text, kind }, userId)
  }

  // ---- What is being read in is one list for the pages, and a page replaces the one it had. Playlists and guides,
  // library folders and media servers each add their part here, and none sends its own alone: a library scan that
  // ended took a playlist's progress off the screen.
  private reading: (() => Record<string, unknown>)[] = []
  /** Adds one's own part to what is being read in */
  reads (part: () => Record<string, unknown>) { this.reading.push(part) }
  /** Everything that is being read in, and how far it is */
  imports (): Record<string, unknown> { return Object.assign({}, ...this.reading.map((part) => part())) }
  /** Tells the pages that it is another now */
  importsChanged () { this.events.send({ type: 'imports', imports: this.imports() }) }
}

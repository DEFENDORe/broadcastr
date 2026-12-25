// The server's shared state: database, settings, events, and the services built on them.
// Services get the App and talk to each other through it.

import { mkdirSync, existsSync, statSync, renameSync, appendFileSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import type { Source } from '@broadcastr/core/types'
import type { Db } from './db/sqlite'
import { openDatabase } from './backup/open'
import { DEFAULT_SERVER_SETTINGS, makePaths, type Paths, type ServerOptions, type ServerSettings } from './config'
import { Auth } from './http/auth'
import { EventBus } from './http/events'
import { ConnectionLimiter } from './net/limiter'
import { streamLimits, loginUrl } from '@broadcastr/core/lib/logins'
import { setUserAgent } from './net/fetch'
import type { Notifier } from './data/notify'

export const VERSION = '0.2.0'

/** The log starts a new file beyond this (bytes); one old one is kept */
const LONGEST_LOG = 5 * 1024 * 1024
/** The last line of a server that was stopped as it should be: without it, it crashed or the computer went off */
export const STOPPED = 'broadcastr stopped'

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
  blockFor (userId: string, item: string, ms = 60_000) { this.blocked.set(userId + '|' + item, Date.now() + ms) }
  isBlocked (userId: string | undefined, item: string) {
    if (!userId) return false
    const k = userId + '|' + item
    const until = this.blocked.get(k)
    if (!until) return false
    if (until < Date.now()) { this.blocked.delete(k); return false }
    return true
  }
  /** A deliberate new play by the user lifts the block */
  unblock (userId: string, item: string) { this.blocked.delete(userId + '|' + item) }
  /** Wrong-password attempts per address: after 10 in 5 minutes, that address waits (sign-in and app logins) */
  private fails = new Map<string, number[]>()
  tooManyFailures (ip: string) {
    const list = (this.fails.get(ip) ?? []).filter((t) => Date.now() - t < 5 * 60_000)
    if (list.length) this.fails.set(ip, list); else this.fails.delete(ip)
    return list.length >= 10
  }
  noteFailure (ip: string) {
    const list = this.fails.get(ip) ?? []
    list.push(Date.now())
    this.fails.set(ip, list.slice(-20))
    if (this.fails.size > 5000) this.fails.clear()
  }
  /** Looks for ffmpeg again (set by the server; used by the settings page) */
  recheckFfmpeg: () => unknown = () => undefined
  /** Closes the server and starts it again (undefined: whoever started it can't) */
  restart?: () => void
  /** Something about the start-up an admin should know: told to the first one who connects */
  notice?: { text: string, kind: 'info' | 'error' }
  /** Tells somebody on their phone, if they asked for that (set by the server: data/notify.ts) */
  phone?: Notifier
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
    this.notice = notice
    this.auth = new Auth(this.db, opts.ownerToken)
    this._settings = { ...DEFAULT_SERVER_SETTINGS, ...(this.db.kvGet<Partial<ServerSettings>>('serverSettings') ?? {}) }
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
    const clean: Partial<ServerSettings> = {}
    for (const k of Object.keys(DEFAULT_SERVER_SETTINGS) as (keyof ServerSettings)[]) {
      if (k in patch && patch[k] !== undefined) (clean as Record<string, unknown>)[k] = patch[k]
    }
    this._settings = { ...before, ...clean }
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

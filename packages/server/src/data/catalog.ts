// Playlists (sources) and TV guides (EPG sources): CRUD, imports in a worker thread, auto-refresh.

import { MATCHING } from '@broadcastr/core/lib/epgMatch'
import { freeGuide, FREE_GUIDE_HOURS } from '@broadcastr/core/lib/freeGuides'
import { Worker } from 'node:worker_threads'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Source, SourceLogin, EpgSource } from '@broadcastr/core/types'
import { HOUR, uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { WorkerJob, WorkerMessage } from '../import/worker'
import { HttpError } from '../http/router'
import { forgetProgrammes } from '../import/forget'

export interface ImportState {
  sourceId: string
  kind: 'content' | 'epg'
  phase: string
  percent?: number
  detail?: string
}

/** How an import ended. `stopped`: given up, by somebody (`cancelled`) or for a newer one of the same (`replaced`) */
interface Ran { ok: boolean, result?: any, error?: string, stopped?: 'cancelled' | 'replaced' }

/** Fields the client may never see (logins stay on the server; admins see them in the editor) */
export function publicSource (s: Source, admin: boolean): Source {
  if (admin) return s
  const { username, password, url, server, epgUrl, logins, ...rest } = s
  let host: string | undefined
  try {
    host = server ? new URL(server.includes('://') ? server : 'http://' + server).host
      : url ? new URL(url).host
      : undefined
  } catch {
    host = undefined
  }
  return { ...rest, server: host }
}

/** Ids name files in the uploads folder, so they are plain: letters, digits, - and _ (never a path) */
function checkId (id: string) {
  if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(400, 'That id is not valid.')
}

const sameLogin = (a: SourceLogin, b: SourceLogin) => a.username === b.username && a.password === b.password

/**
 * A source's extra logins as they are kept: only the fields there are, no blanks, no login twice,
 * a sane count. What the provider said about a login (`known`) stays with it for as long as its
 * username and password are the same.
 */
function cleanLogins (logins: SourceLogin[] | undefined, known: SourceLogin[] | undefined): SourceLogin[] | undefined {
  if (!Array.isArray(logins)) return undefined
  const out: SourceLogin[] = []
  for (const l of logins) {
    if (!l || typeof l.username !== 'string' || typeof l.password !== 'string') continue
    const login: SourceLogin = { username: l.username.trim(), password: l.password.trim() }
    if (!login.username || !login.password || out.some((o) => sameLogin(o, login))) continue
    const streams = Number(l.maxConnections)
    if (Number.isInteger(streams) && streams > 0 && streams <= 99) login.maxConnections = streams
    const was = known?.find((k) => sameLogin(k, login))
    if (was?.account) login.account = was.account
    if (was?.problem) login.problem = was.problem
    out.push(login)
    if (out.length >= 32) break
  }
  return out.length ? out : undefined
}

export class Catalog {
  private workers = new Map<string, Worker>()
  /** How each of them is given up */
  private stops = new Map<string, (how: 'cancelled' | 'replaced') => void>()
  readonly imports: Record<string, ImportState> = {}
  private refreshTimer: ReturnType<typeof setInterval>
  private closed = false
  /** Extra virtual sources (media libraries, media servers) */
  virtual: () => Source[] = () => []

  constructor (private app: App, private workerFile: string) {
    app.reads(() => this.imports)
    this.refreshTimer = setInterval(() => this.autoRefresh(), 10 * 60_000)
    this.refreshTimer.unref?.()
    setTimeout(() => this.autoRefresh(), 5000).unref?.()
  }

  private get db () { return this.app.db }
  uploadPath (id: string) { return join(this.app.paths.data, 'uploads', id) }

  // ---------------------------------------------------------------- sources

  /** Real playlists plus the virtual sources of libraries and media servers */
  all (): Source[] {
    return [...this.app.sources(), ...this.virtual()].sort((a, b) => a.name.localeCompare(b.name))
  }

  enabledIds (): string[] { return this.all().filter((s) => s.enabled).map((s) => s.id) }

  saveSource (src: Source) {
    if (src.type === 'library' || src.type === 'media') {
      throw new HttpError(400, 'This source is managed in Settings, under Media library.')
    }
    if (!src.id) src.id = uid()
    checkId(src.id)
    const prev = this.app.source(src.id)
    // Keep fields the client doesn't send back (import results)
    const next: Source = { ...prev, ...src }
    // The stream limit is the one setting whose "not set" means something (follow the provider):
    // left out of what was sent, it is cleared rather than kept
    if (src.maxConnections == null) delete next.maxConnections
    next.logins = cleanLogins(src.logins ?? prev?.logins, prev?.logins)
    if (!next.logins) delete next.logins
    this.db.run('INSERT OR REPLACE INTO sources (id, data) VALUES (?, ?)', next.id, JSON.stringify(next))
    this.app.invalidateSources()
    this.app.limiter.forget(next.id)
    this.app.changed(['sources'])
    return next
  }

  patchSource (id: string, patch: Partial<Source>) {
    const cur = this.app.source(id)
    if (!cur) return
    const next = { ...cur, ...patch }
    // An import reports on the logins it started with; someone may have edited them since
    if (patch.logins) next.logins = cleanLogins(cur.logins, patch.logins)
    for (const k of Object.keys(patch) as (keyof Source)[]) if (patch[k] === undefined) delete next[k]
    this.db.run('UPDATE sources SET data = ? WHERE id = ?', JSON.stringify(next), id)
    this.app.invalidateSources()
    this.app.changed(['sources'])
  }

  deleteSource (id: string) {
    this.cancel(id)
    this.db.tx(() => {
      this.db.run('DELETE FROM channels WHERE source_id = ?', id)
      this.db.run('DELETE FROM movies WHERE source_id = ?', id)
      this.db.run("DELETE FROM episodes WHERE series_key IN (SELECT id FROM series WHERE source_id = ?)", id)
      this.db.run('DELETE FROM series WHERE source_id = ?', id)
      this.db.run('DELETE FROM groups WHERE source_id = ?', id)
      this.db.run('DELETE FROM sources WHERE id = ?', id)
    })
    rmSync(this.uploadPath(id), { force: true })
    if (this.epg('src-' + id)) this.deleteEpg('src-' + id)
    this.app.invalidateSources()
    this.app.changed(['channels', 'movies', 'series', 'groups', 'programmes', 'sources', 'episodes'])
  }

  /** Stores an uploaded playlist so it can be re-read on refresh. */
  /** Where an uploaded playlist / guide goes (the folder is created) */
  uploadTarget (id: string) {
    mkdirSync(join(this.app.paths.data, 'uploads'), { recursive: true })
    return this.uploadPath(id)
  }

  // ---------------------------------------------------------------- guides

  epgs (): EpgSource[] {
    return this.db.all<{ data: string }>(
      'SELECT data FROM epg_sources ORDER BY sort'
    ).map((r) => JSON.parse(r.data) as EpgSource)
  }
  epg (id: string) { return this.db.docs<EpgSource>('epg_sources').get(id) }

  saveEpg (e: EpgSource) {
    if (!e.id) e.id = uid()
    checkId(e.id)
    const prev = this.epg(e.id)
    const next: EpgSource = { ...prev, ...e }
    if (next.order === undefined) next.order = this.epgs().length
    delete (next as { file?: unknown }).file
    this.db.run(
      'INSERT OR REPLACE INTO epg_sources (id, data, sort) VALUES (?, ?, ?)',
      next.id, JSON.stringify(next), next.order
    )
    this.app.changed(['epg'])
    return next
  }

  patchEpg (id: string, patch: Partial<EpgSource>) {
    const cur = this.epg(id)
    if (!cur) return
    const next = { ...cur, ...patch }
    for (const k of Object.keys(patch) as (keyof EpgSource)[]) if (patch[k] === undefined) delete next[k]
    this.db.run('UPDATE epg_sources SET data = ?, sort = ? WHERE id = ?', JSON.stringify(next), next.order ?? 0, id)
    this.app.changed(['epg'])
  }

  deleteEpg (id: string) {
    this.cancel('epg:' + id)
    const prefix = id + '|'
    // (its programmes a few at a time: with the guide itself gone they are shown nowhere meanwhile)
    const last = Number(this.db.get<{ m: number }>('SELECT MAX(id) m FROM programmes')?.m ?? 0)
    void forgetProgrammes(this.db, 'epg_key >= ? AND epg_key < ? AND id <= ?', prefix, prefix + '￿', last)
      .then(() => this.app.changed(['programmes']))
      .catch((e) => this.app.log('warn', `a guide's programmes could not be removed: ${(e as Error).message}`))
    this.db.tx(() => {
      this.db.run('DELETE FROM epg_channels WHERE epg_source_id = ?', id)
      this.db.run('DELETE FROM epg_sources WHERE id = ?', id)
    })
    rmSync(this.uploadPath('epg-' + id), { force: true })
    this.app.changed(['epg', 'programmes'])
  }

  /** The guides in this order; one that isn't named keeps its place after those that are */
  orderEpgs (ids: string[]) {
    const place = new Map(ids.map((id, i) => [id, i]))
    const list = this.epgs()
    if (!list.some((e) => place.has(e.id))) return
    // (a stable sort: those not named stay in the order they had)
    list.sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9))
    this.db.tx(() =>
      list.forEach((e, k) => {
        e.order = k
        this.db.run('UPDATE epg_sources SET data = ?, sort = ? WHERE id = ?', JSON.stringify(e), k, e.id)
      }))
    this.app.changed(['epg'])
  }

  /** Makes sure a playlist's own guide (Xtream xmltv.php / M3U url-tvg) is in the guide list. */
  ensureProviderEpg (source: Source, url: string | undefined): EpgSource | undefined {
    const id = 'src-' + source.id
    const existing = this.epg(id)
    if (!url) {
      if (existing && !existing.fileName) this.deleteEpg(id)
      return undefined
    }
    if (existing) {
      if (existing.url !== url) this.patchEpg(id, { url })
      return { ...existing, url }
    }
    return this.saveEpg({
      id,
      name: `${source.name} (provider guide)`,
      enabled: true,
      order: this.epgs().length,
      url,
      ownerSourceId: source.id,
    })
  }

  // ---------------------------------------------------------------- imports

  private setImport (key: string, patch: Partial<ImportState> | null, kind: 'content' | 'epg') {
    if (patch === null) delete this.imports[key]
    else this.imports[key] = { ...(this.imports[key] ?? { sourceId: key, kind, phase: 'Starting' }), ...patch }
    this.app.importsChanged()
  }

  /**
   * Gives up an import that is running. Whoever waits for it hears that (`stopped`): left waiting for ever, as it
   * once was, nothing noted that it was cancelled, and the timer started it again within ten minutes.
   */
  cancel (key: string, how: 'cancelled' | 'replaced' = 'cancelled') {
    this.stops.get(key)?.(how)
    if (this.imports[key]) this.setImport(key, null, 'content')
  }

  private run (
    key: string,
    kind: 'content' | 'epg',
    job: WorkerJob,
    onMsg: (m: WorkerMessage) => void
  ): Promise<Ran> {
    this.cancel(key, 'replaced')
    const worker = new Worker(this.workerFile, {
      workerData: { dbPath: this.app.paths.db, userAgent: this.app.settings.userAgent },
    })
    this.workers.set(key, worker)
    this.setImport(key, { phase: 'Starting' }, kind)
    return new Promise((resolve) => {
      const finish = (r: Ran) => {
        if (this.workers.get(key) === worker) {
          this.workers.delete(key)
          this.stops.delete(key)
          this.setImport(key, null, kind)
        }
        void worker.terminate()
        resolve(r)
      }
      this.stops.set(key, (stopped) => finish({ ok: false, stopped }))
      worker.on('message', (m: WorkerMessage) => {
        if (this.workers.get(key) !== worker) return
        if (m.type === 'progress') this.setImport(key, { phase: m.phase, percent: m.percent, detail: m.detail }, kind)
        else if (m.type === 'changed') this.app.changed(m.tables)
        else if (m.type === 'done') finish({ ok: true, result: m.result })
        else if (m.type === 'error') finish({ ok: false, error: m.message })
        else onMsg(m)
      })
      worker.on('error', (e) => finish({ ok: false, error: 'Import crashed: ' + e.message }))
      worker.on('exit', (code) => {
        if (this.workers.get(key) === worker) {
          finish({ ok: false, error: code ? `Import stopped (exit ${code})` : 'Cancelled' })
        }
      })
      worker.postMessage(job)
    })
  }

  /** Providers being asked what they offer, at the moment */
  private looking = new Set<Worker>()

  /**
   * What a provider offers (import/xtream.ts, `lookAtProvider`). In a worker, as its channel list
   * may be tens of megabytes and reading that here would hold up whoever is watching. The source
   * need not be saved. Ends early when `signal` says nobody is waiting for it any more.
   */
  look (source: Source, signal: AbortSignal): Promise<Pick<Source, 'account' | 'offers'>> {
    const worker = new Worker(this.workerFile, {
      workerData: { dbPath: this.app.paths.db, userAgent: this.app.settings.userAgent },
    })
    this.looking.add(worker)
    return new Promise<Pick<Source, 'account' | 'offers'>>((resolve, reject) => {
      worker.on('message', (m: WorkerMessage) => {
        if (m.type === 'done') resolve(m.result as Pick<Source, 'account' | 'offers'>)
        else if (m.type === 'error') reject(new HttpError(502, m.message))
      })
      worker.on('error', (e) => reject(e))
      worker.on('exit', () => reject(new Error('Stopped')))
      if (signal.aborted) reject(new Error('Stopped'))
      signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })
      worker.postMessage({ job: 'look', source } satisfies WorkerJob)
    }).finally(() => { this.looking.delete(worker); void worker.terminate() })
  }

  /** Refreshes that failed, and how many times in a row (forgotten when the server restarts) */
  private failures = new Map<string, { n: number, at: number }>()
  /** Imports somebody cancelled, and when (forgotten too) */
  private cancelled = new Map<string, number>()

  /**
   * Was this import given up? By somebody: that is no failure to tell anybody of, but the timer leaves it alone for
   * an hour (see `backingOff`), unless what it was for has been deleted. For a newer one of the same: that one
   * says how it went.
   */
  private gaveUp (key: string, r: Ran, stillThere: boolean) {
    if (r.stopped === 'cancelled' && stillThere) this.cancelled.set(key, Date.now())
    return !!r.stopped
  }

  /** Notes how a refresh went. True when people should be told about a failure. */
  private noteResult (key: string, ok: boolean, auto: boolean) {
    this.cancelled.delete(key)
    if (ok) { this.failures.delete(key); return false }
    const n = (this.failures.get(key)?.n ?? 0) + 1
    this.failures.set(key, { n, at: Date.now() })
    // Asked for by a person: always. On the timer: the first time only, not every retry
    return !auto || n === 1
  }

  /**
   * Is an automatic refresh of this still waiting after a failure? The wait doubles each time
   * (20 minutes, 40, … up to 6 hours): an expired account or a dead guide address used to be
   * downloaded again every 10 minutes for ever, with an error on everyone's screen each time.
   * One that somebody cancelled waits an hour. A person who asks for either gets it at once.
   */
  private backingOff (key: string) {
    if (Date.now() - (this.cancelled.get(key) ?? 0) < HOUR) return true
    const f = this.failures.get(key)
    return !!f && Date.now() - f.at < Math.min(6 * HOUR, 10 * 60_000 * 2 ** f.n)
  }

  async importSource (id: string, opts: { withEpg?: boolean, auto?: boolean } = {}) {
    const source = this.app.source(id)
    if (!source) throw new HttpError(404, 'No such source')
    const started = Date.now()
    const filePath = source.type === 'm3u' && !source.url && existsSync(this.uploadPath(id))
      ? this.uploadPath(id)
      : undefined
    if (source.type === 'm3u' && !source.url && !filePath) {
      throw new HttpError(400, 'This playlist has no URL or uploaded file.')
    }
    const r = await this.run(id, 'content', { job: 'content', source, filePath }, (m) => {
      if (m.type === 'patchSource') this.patchSource(id, m.patch)
    })
    if (this.gaveUp('src:' + id, r, !!this.app.source(id))) return
    // (what came is kept, but a list that is missing counts as a failure: it is tried again, less and less often)
    const incomplete = !!this.app.source(id)?.incomplete
    const tell = this.noteResult('src:' + id, r.ok && !incomplete, !!opts.auto)
    if (r.ok && incomplete && tell) {
      const why = this.app.source(id)?.status
      if (why) this.app.toast(`${source.name}: ${why}`, 'error')
    }
    if (!r.ok) {
      this.patchSource(id, { status: r.error })
      if (tell) this.app.toast(`${source.name}: ${r.error}`, 'error')
      return
    }
    this.patchSource(id, { lastImportMs: Date.now() - started })
    this.app.changed(['channels', 'movies', 'series', 'groups'])
    this.afterContent.forEach((f) => f())
    const epg = this.ensureProviderEpg(this.app.source(id)!, r.result?.epgUrl)
    if (epg && opts.withEpg !== false && epg.enabled) await this.importEpg(epg.id, opts.auto)
  }

  async importEpg (id: string, auto = false) {
    const epg = this.epg(id)
    if (!epg) throw new HttpError(404, 'No such guide')
    const started = Date.now()
    const filePath = !epg.url && existsSync(this.uploadPath('epg-' + id)) ? this.uploadPath('epg-' + id) : undefined
    const r = await this.run(
      'epg:' + id,
      'epg',
      { job: 'epg', epg: { ...epg, filePath }, keepDays: this.app.settings.guideDays },
      (m) => {
        if (m.type === 'patchEpg') this.patchEpg(id, m.patch)
      }
    )
    if (this.gaveUp('epg:' + id, r, !!this.epg(id))) return
    const tell = this.noteResult('epg:' + id, r.ok, auto)
    if (!r.ok) {
      this.patchEpg(id, { status: r.error })
      if (tell) this.app.toast(`${epg.name}: ${r.error}`, 'error')
      return
    }
    this.patchEpg(id, { lastImportMs: Date.now() - started })
    this.app.changed(['programmes', 'epg'])
    this.afterEpg.forEach((f) => f())
  }

  /** Hooks run after a playlist or login was read */
  afterContent = new Set<() => void>()

  /** Hooks run after a guide import (series recording rules look for new airings) */
  afterEpg = new Set<() => void>()

  /** Sources and guides whose data is older than the configured interval, each with what reads it again */
  private due () {
    const s = this.app.settings
    const out: { key: string, read: () => Promise<void> }[] = []
    const refreshingGuides = new Set<string>()
    for (const src of this.app.sources()) {
      if (!src.enabled || this.workers.has(src.id) || this.backingOff('src:' + src.id)) continue
      if (src.type === 'm3u' && !src.url && !existsSync(this.uploadPath(src.id))) continue
      const stale = !src.lastSync || Date.now() - src.lastSync > s.refreshHours * HOUR
      if (stale || src.incomplete) {
        out.push({ key: 'src:' + src.id, read: () => this.importSource(src.id, { withEpg: stale, auto: true }) })
        if (stale) refreshingGuides.add('src-' + src.id)
      }
    }
    for (const epg of this.epgs()) {
      if (
        !epg.enabled
        || refreshingGuides.has(epg.id)
        || this.workers.has('epg:' + epg.id)
        || this.backingOff('epg:' + epg.id)
      ) {
        continue
      }
      // (the free guides are somebody's gift: they are fetched once a day, however often the others are)
      const hours = freeGuide(epg.url) ? Math.max(FREE_GUIDE_HOURS, s.epgRefreshHours) : s.epgRefreshHours
      const stale = !epg.lastSync || Date.now() - epg.lastSync > hours * HOUR || (epg.matching ?? 0) < MATCHING
      if (stale && (epg.url || existsSync(this.uploadPath('epg-' + epg.id)))) {
        out.push({ key: 'epg:' + epg.id, read: () => this.importEpg(epg.id, true) })
      }
    }
    return out
  }

  private refreshing = false

  /**
   * Refresh sources and guides whose data is older than the configured interval, one after another. Read together
   * they go stale together, and all at once, each in a thread of its own, they wrote to the database back to back:
   * whatever is written here (who watches what, every half minute) waited for seconds, and so did every channel
   * that is on. What a person asks for doesn't come this way, and starts at once.
   */
  autoRefresh () {
    if (this.refreshing) return
    this.refreshing = true
    void this.refresh()
      .catch((e) => this.app.log('warn', `refreshing what is old stopped: ${(e as Error).message}`))
      .then(() => { this.refreshing = false })
  }

  private async refresh () {
    const tried = new Set<string>()
    for (;;) {
      // (looked up anew each time: by its turn, it may have been read by hand, turned off or deleted)
      const next = this.closed ? undefined : this.due().find((d) => !tried.has(d.key))
      if (!next) return
      tried.add(next.key)
      await next.read().catch(() => undefined)
    }
  }

  close () {
    this.closed = true
    clearInterval(this.refreshTimer)
    for (const w of [...this.workers.values(), ...this.looking]) void w.terminate()
    this.workers.clear()
    this.stops.clear()
  }
}

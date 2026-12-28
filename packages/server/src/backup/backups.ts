// Keeps backups of the database: every night by itself, or when asked, and puts one back.
// What is in one, and how many are kept: file.ts.

import { renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { BackupInfo, BackupStatus } from '@broadcastr/core/types'
import type { App } from '../app'
import { HttpError } from '../http/router'
import { clearCopies, clearHalves, listBackups, removeDb, type BackupKind } from './file'
import { restoreFile } from './open'
import type { BackupDone, BackupJob } from './worker'

const HOUR = 3600_000
/** In the small hours, when the fewest people are watching; a computer that is off then catches up later */
const NIGHT = 4
/** A database with more than this in it (bytes) isn't compacted: see there */
const MOST_COMPACTED = 150e6

export class Backups {
  private timer: NodeJS.Timeout
  private busy: Promise<unknown> | null = null
  private worker: Worker | null = null
  private error = ''
  private copyError = ''
  private failed = 0

  /** Is nothing playing, recording or being read in? (set by the server) */
  quiet: () => boolean = () => true
  private compactDue = false

  /**
   * What is deleted from the database leaves room in the file that is only given back when it is written out
   * anew: after a few guide imports a quarter of it was empty. Done after the night's backup, when a fifth or
   * more is, and only while nothing plays: everything waits for the second or two it takes. For a big one that
   * would be a minute, and a gigabyte of memory: there the next guide that is read has the room again.
   */
  private compact () {
    if (!this.compactDue || !this.quiet()) return
    try {
      const n = (q: string) => Number(Object.values(this.app.db.get(q) ?? {})[0]) || 0
      const pages = n('PRAGMA page_count')
      const empty = n('PRAGMA freelist_count')
      const used = (pages - empty) * n('PRAGMA page_size')
      this.compactDue = false
      if (!pages || empty / pages < 0.2 || used > MOST_COMPACTED) return
      this.app.db.exec('VACUUM')
      this.app.log('info', `the database was compacted: ${Math.round(empty / pages * 100)}% of it was empty`)
    } catch (e) {
      this.app.log('warn', `the database could not be compacted: ${(e as Error).message}`)
    }
  }

  constructor (private app: App, private workerFile: string) {
    // What one that was cut short left behind the last time (see file.ts), and one that was being looked at
    clearCopies(app.paths.tmp)
    clearHalves(app.paths.backups, app.serverId)
    try { removeDb(this.checked) } catch { /* the next time */ }
    this.timer = setInterval(() => void this.nightly(), 10 * 60_000)
    this.timer.unref?.()
    setTimeout(() => void this.nightly(), 3 * 60_000).unref?.()
  }

  /** Where a backup somebody chose is unpacked and looked at */
  private get checked () { return join(this.app.paths.tmp, 'restore-check.db') }

  private get copyDir () {
    return this.app.settings.backupCopyDir.trim() ? resolve(this.app.settings.backupCopyDir.trim()) : ''
  }

  private async nightly () {
    this.compact()
    if (!this.app.settings.backups || this.busy || !this.app.auth.hasUsers) return
    const last = listBackups(this.app.paths.backups).find((b) =>
      b.kind === 'nightly' && b.serverId === this.app.serverId)?.made
      ?? 0
    const age = Date.now() - last
    const due = age > 26 * HOUR || (age > 12 * HOUR && new Date().getHours() === NIGHT)
    // (one that failed is tried again, but not every ten minutes)
    if (!due || Date.now() - this.failed < 3 * HOUR) return
    await this.make('nightly').then(() => { this.compactDue = true }, () => undefined)
    this.compact()
  }

  async make (kind: BackupKind) {
    const { paths } = this.app
    try {
      const done = await this.work({
        job: 'make',
        dbPath: paths.db,
        dir: paths.backups,
        tmpDir: paths.tmp,
        kind,
        copyDir: this.copyDir || undefined,
      })
      this.error = ''
      this.failed = 0
      this.copyError = done.copyError ?? ''
      if (done.copyError) this.app.log('warn', `the backup wasn't copied to ${this.copyDir}: ${done.copyError}`)
      this.app.log('info', `backup made: ${done.made!.name} (${(done.made!.size / 1e6).toFixed(1)} MB)`)
      return done.made!
    } catch (e) {
      this.error = (e as Error).message
      this.failed = Date.now()
      this.app.log('error', `the backup failed: ${this.error}`)
      if (kind === 'nightly') this.app.phone?.tell({ kind: 'server', title: 'The backup failed', text: this.error })
      throw e
    } finally {
      this.app.changed(['backups'])
    }
  }

  status (): BackupStatus {
    const seen = new Set<string>()
    const list: BackupInfo[] = []
    for (const dir of [this.app.paths.backups, this.copyDir]) {
      if (!dir) continue
      for (const { name, made, kind, size, serverId } of listBackups(dir)) {
        if (seen.has(name)) continue
        seen.add(name)
        list.push({ name, made, kind, size, other: serverId !== this.app.serverId || undefined })
      }
    }
    return {
      list: list.sort((a, b) => b.made - a.made),
      folder: this.app.paths.backups,
      busy: !!this.busy,
      error: this.error,
      copyError: this.copyError,
    }
  }

  /** Checks the chosen backup, keeps one of how things are now, and starts the server again with it */
  async restore (name: string) {
    const restart = this.app.restart
    if (!restart) throw new HttpError(501, "This server can't restart itself, so it can't restore a backup.")
    // (only names from the list: the name never becomes a path by itself)
    const dir = [this.app.paths.backups, this.copyDir].find((d) => d && listBackups(d).some((b) => b.name === name))
    if (!dir) throw new HttpError(404, 'That backup is gone.')
    const ready = restoreFile(this.app.paths)
    const { checked } = this
    try {
      await this.work({ job: 'unpack', file: join(dir, name), to: checked })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
    // Best effort: a restore may well be because this database no longer reads
    await this.make('restore').catch(() => undefined)
    try { renameSync(checked, ready) } catch (e) { rmSync(checked, { force: true }); throw e }
    this.app.log('warn', `restoring the backup ${name}: starting again`)
    restart()
  }

  /** One at a time, each in a thread of its own that ends with it */
  private async work (job: BackupJob) {
    while (this.busy) await this.busy.catch(() => undefined)
    const run = new Promise<Extract<BackupDone, { ok: true }>>((done, fail) => {
      const w = new Worker(this.workerFile, { workerData: job })
      this.worker = w
      w.once('message', (m: BackupDone) => {
        if (m.ok) done(m)
        else {
          fail(new Error(
            m.damaged ? 'Part of the database is damaged. Restore the latest backup to repair it.' : m.error
          ))
        }
      })
      w.once('error', fail)
      w.once('exit', () => fail(new Error('The backup was interrupted.')))
    })
    this.busy = run
    try { return await run } finally { this.busy = null; this.worker = null }
  }

  close () {
    clearInterval(this.timer)
    void this.worker?.terminate()
  }
}

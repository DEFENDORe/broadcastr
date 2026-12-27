// Opens the database when the server starts, and looks after it on the way: puts back a backup
// somebody chose, keeps a copy before a new version changes the database, and when the file turns
// out to be broken (a power cut, a failing disk) goes on with the latest good backup.

import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { Paths } from '../config'
import { Db } from '../db/sqlite'
import { SCHEMA_VERSION, tooOld } from '../db/schema'
import { applyBackup, isDamaged, listBackups, makeBackup, removeDb, unpack } from './file'

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void

/** A checked, unpacked backup lies here from the moment it is chosen until the server has started again */
export const restoreFile = (p: Paths) => join(p.data, 'restore.db')

export interface Opened { db: Db, notice?: { text: string, kind: 'info' | 'error', told?: () => void } }

/** Reads a little of what everything depends on: SQLite opens a broken file without a word */
function readable (path: string) {
  const db = new Db(path, { migrate: false })
  try {
    if (db.get("SELECT 1 FROM sqlite_schema WHERE name = 'kv'")) {
      for (const t of ['kv', 'users', 'sources', 'epg_sources', 'sessions']) db.all(`SELECT * FROM ${t}`)
    }
    return Number(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version)
  } finally { db.close() }
}

/**
 * A database a later version has changed (somebody went back to this one) mostly works, but what this version doesn't
 * know of may be lost without a word. Said in the log every time, and to an admin once for each such version.
 */
function isNewer (db: Db, version: number, log: Log): Opened['notice'] {
  if (version <= SCHEMA_VERSION) return undefined
  log('warn', `this database was changed by a newer version of broadcastr (it is at ${version}, this one knows ${SCHEMA_VERSION})`)
  if (db.kvGet<number>('newerDatabase') === version) return undefined
  return {
    kind: 'error',
    told: () => db.kvSet('newerDatabase', version),
    text: 'This server was used with a newer version of broadcastr. To stay with this older one, restore the backup called “Before an update” in Settings → Backups. Otherwise install the newer version again.',
  }
}

export function openDatabase (paths: Paths, log: Log): Opened {
  const chosen = restoreFile(paths)
  let version = 0
  let damaged = false
  try {
    if (existsSync(paths.db)) version = readable(paths.db)
  } catch (e) {
    if (!isDamaged(e)) throw e
    damaged = true
    log('error', `the database is damaged: ${(e as Error).message}`)
  }

  if (damaged) {
    const aside = join(
      paths.data,
      `broadcastr-damaged-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}.db`
    )
    for (const end of ['', '-wal', '-shm']) if (existsSync(paths.db + end)) renameSync(paths.db + end, aside + end)
    log('warn', `the damaged database was put aside as ${aside}`)
    if (!existsSync(chosen)) {
      const good = listBackups(paths.backups).find((b) => {
        try {
          unpack(join(paths.backups, b.name), chosen)
          return true
        } catch (e) {
          log('warn', `${b.name}: ${(e as Error).message}`)
          return false
        }
      })
      const db = new Db(paths.db)
      if (!good) {
        return {
          db,
          notice: {
            kind: 'error',
            text: 'The database was damaged and there was no backup to go back to, so broadcastr starts empty. The damaged file was kept in the data folder.',
          },
        }
      }
      applyBackup(db, chosen, true, paths.recordings)
      removeDb(chosen)
      log('warn', `went back to the backup ${good.name}`)
      return {
        db,
        notice: {
          kind: 'error',
          text: `The database was damaged. Broadcastr went back to the backup of ${new Date(good.made).toLocaleString()}.`,
        },
      }
    }
  } else if (version > 0 && version < SCHEMA_VERSION && !tooOld(version)) {
    try {
      log(
        'info',
        `new version: the database was backed up first (${makeBackup(paths.db, paths.backups, paths.tmp, 'update').name})`
      )
    } catch (e) {
      log('warn', `couldn't back up the database before the update: ${(e as Error).message}`)
    }
  }

  const db = new Db(paths.db)
  if (!existsSync(chosen)) return { db, notice: isNewer(db, version, log) }
  try {
    applyBackup(db, chosen, damaged || !version, paths.recordings)
    // (its tables are as the newer version made them for good, and an admin has done what there is to do)
    if (version > SCHEMA_VERSION) db.kvSet('newerDatabase', version)
    log('info', 'the backup was restored')
    return { db, notice: { kind: 'info', text: 'The backup was restored. Playlists and guides are being read again.' } }
  } catch (e) {
    log('error', `the backup was not restored: ${(e as Error).message}`)
    return {
      db,
      notice: { kind: 'error', text: `The backup was not restored, and nothing was changed: ${(e as Error).message}` },
    }
  } finally {
    removeDb(chosen)
  }
}

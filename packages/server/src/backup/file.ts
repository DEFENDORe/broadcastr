// What a backup is, and the work on it: making one, checking one, and putting one back. No app
// state in here, because it runs in three places: the backup thread, and at start-up before and
// instead of opening the database.
//
// A backup is a compressed SQLite file with everything a person made or would miss. Left out is
// what is fetched again by itself (the guide, TMDB's answers), which is most of the database.

import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { DatabaseSync as DatabaseSyncT } from 'node:sqlite'
import { Db } from '../db/sqlite'
import { SCHEMA_VERSION, tooOld } from '../db/schema'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncT }

/** Why a backup was made: every night, by hand, before a new version changed the database, before a restore */
export type BackupKind = 'nightly' | 'manual' | 'update' | 'restore'
export interface BackupFile { name: string, serverId: string, made: number, kind: BackupKind, size: number }

/** Fetched again by itself */
const LEFT_OUT = new Set(['programmes', 'epg_channels', 'tmdb', 'probes', 'sign_ins'])

const NAME =
  /^broadcastr-([a-z0-9]{1,16})-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)-(nightly|manual|update|restore)\.db\.gz$/
/** Nightly ones: the last week, then one a week for a month. Of the others, the latest few. */
const NIGHTS = 7
const WEEKS = 4
const OTHERS = 5
const WEEK = 7 * 86400_000

type Raw = DatabaseSyncT
/** (the guide's index of words, with the tables it keeps for itself: made anew from the guide) */
const MADE_OF_OTHERS = "name NOT LIKE 'programmes_words%'"
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
const tables = (db: Raw, schema = 'main') =>
  (db.prepare(`SELECT name FROM ${schema}.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND ${MADE_OF_OTHERS}`).all() as { name: string }[])
    .map((t) => t.name)
const versionOf = (db: Raw, schema = 'main') =>
  Number((db.prepare(`PRAGMA ${schema}.user_version`).get() as { user_version: number }).user_version)

/** The database file itself is broken (rather than locked, not readable, or the disk being full) */
export function isDamaged (e: unknown) {
  const code = (e as { errcode?: number })?.errcode
  return typeof code === 'number' && [11, 26].includes(code & 0xff)
}

export function removeDb (path: string) {
  for (const end of ['', '-wal', '-shm', '-journal']) rmSync(path + end, { force: true })
}

// ---------------------------------------------------------------- the folder

export function listBackups (dir: string): BackupFile[] {
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return [] }
  const out: BackupFile[] = []
  for (const name of names) {
    const m = NAME.exec(name)
    if (!m) continue
    try {
      const [, serverId, y, mo, d, h, mi, s, kind] = m
      out.push({
        name,
        serverId,
        made: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s),
        kind: kind as BackupKind,
        size: statSync(join(dir, name)).size,
      })
    } catch { /* gone in the meantime */ }
  }
  return out.sort((a, b) => b.made - a.made)
}

/** Which of one server's backups are no longer needed */
export function outdated (list: BackupFile[]): BackupFile[] {
  const newest = [...list].sort((a, b) => b.made - a.made)
  const nightly = newest.filter((b) => b.kind === 'nightly')
  const keep = new Set(nightly.slice(0, NIGHTS))
  // (the oldest of each week: a newest would be replaced every night, and none would ever get old)
  const weeks = new Map<number, BackupFile>()
  for (const b of nightly) weeks.set(Math.floor(b.made / WEEK), b)
  for (const b of [...weeks.values()].slice(0, WEEKS + 1)) keep.add(b)
  for (const kind of ['manual', 'update', 'restore']) {
    newest.filter((b) => b.kind === kind).slice(0, OTHERS).forEach((b) => keep.add(b))
  }
  return newest.filter((b) => !keep.has(b))
}

export function prune (dir: string, serverId: string) {
  for (const b of outdated(listBackups(dir).filter((x) => x.serverId === serverId))) {
    rmSync(join(dir, b.name), { force: true })
  }
}

/** The copy a backup is packed from, in the folder for what is only needed for a moment */
const COPY = /^backup-\d+-\d+\.db(-wal|-shm|-journal)?$/

/**
 * A backup that is cut short (the server stopped or was updated, the power went) takes nothing away after itself:
 * the copy it was packed from, most of the database, stayed for good. Gone when the server starts, as nothing is
 * being made then.
 */
export function clearCopies (tmpDir: string) {
  let names: string[] = []
  try { names = readdirSync(tmpDir) } catch { return }
  for (const name of names) {
    if (COPY.test(name)) try { rmSync(join(tmpDir, name), { force: true }) } catch { /* the next time */ }
  }
}

/**
 * …and the backups this server only wrote half of. Never another server's: a folder may be shared, and that one
 * may be writing it now.
 */
export function clearHalves (dir: string, serverId: string) {
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    if (!name.endsWith('.part') || NAME.exec(name.slice(0, -'.part'.length))?.[1] !== serverId) continue
    try { rmSync(join(dir, name), { force: true }) } catch { /* the next time */ }
  }
}

/** Writes a file so that it is either there completely or not at all */
export function writeWhole (path: string, data: Uint8Array) {
  const part = path + '.part'
  try {
    writeFileSync(part, data, { mode: 0o600 })
    const fd = openSync(part, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(part, path)
  } catch (e) {
    rmSync(part, { force: true })
    throw e
  }
}

// ---------------------------------------------------------------- making one

/** Copies the database as it is at this moment into `dir`. Others can go on using it meanwhile. */
export function makeBackup (dbPath: string, dir: string, tmpDir: string, kind: BackupKind): BackupFile {
  mkdirSync(dir, { recursive: true })
  mkdirSync(tmpDir, { recursive: true })
  const tmp = join(tmpDir, `backup-${process.pid}-${Date.now()}.db`)
  let serverId = ''
  try {
    const out = new DatabaseSync(tmp)
    try {
      // (a half-made copy is thrown away, so it needs no safety of its own)
      out.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 15000')
      out.prepare('ATTACH ? AS src').run(dbPath)
      out.exec('BEGIN')
      const made = out.prepare(
        `SELECT sql FROM src.sqlite_schema WHERE type = 'table' AND sql IS NOT NULL
          AND name NOT LIKE 'sqlite_%' AND ${MADE_OF_OTHERS}`
      ).all() as { sql: string }[]
      for (const t of made) out.exec(t.sql)
      for (const t of tables(out)) {
        if (!LEFT_OUT.has(t)) out.exec(`INSERT INTO main.${quoted(t)} SELECT * FROM src.${quoted(t)}`)
      }
      const version = versionOf(out, 'src')
      const id = out.prepare("SELECT value FROM main.kv WHERE key = 'serverId'").get() as { value: string } | undefined
      serverId = String(id ? JSON.parse(id.value) : '').replace(/[^a-z0-9]/g, '').slice(0, 16) || 'server'
      out.exec('COMMIT')
      out.exec('DETACH src')
      out.exec(`PRAGMA user_version = ${version}`)
    } finally { out.close() }
    const made = Math.floor(Date.now() / 1000) * 1000
    const stamp = new Date(made).toISOString().slice(0, 19).replace(/[-:]/g, '')
    const name = `broadcastr-${serverId}-${stamp}-${kind}.db.gz`
    const data = gzipSync(readFileSync(tmp))
    writeWhole(join(dir, name), data)
    return { name, serverId, made, kind, size: data.length }
  } finally {
    removeDb(tmp)
  }
}

// ---------------------------------------------------------------- putting one back

/** Unpacks a backup to `to`, checks it, and brings it up to this version's database. Throws if it is no good. */
export function unpack (file: string, to: string) {
  removeDb(to)
  const no = (why: string) => new Error(`This backup can't be used: ${why}`)
  try {
    let data: Buffer
    try { data = gunzipSync(readFileSync(file)) } catch (e) {
      throw no((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'the file is gone.' : 'the file is damaged.')
    }
    writeFileSync(to, data, { mode: 0o600 })
    const db = new DatabaseSync(to)
    try {
      const version = versionOf(db)
      if (version > SCHEMA_VERSION) throw no('it was made by a newer version of broadcastr. Update broadcastr first.')
      if (tooOld(version)) throw no('it was made by a version from before the first release of broadcastr.')
      const check = db.prepare('PRAGMA quick_check').get() as { quick_check: string }
      if (version < 1 || check.quick_check !== 'ok') throw no('the file is damaged.')
      if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) throw no('there is no admin profile in it.')
    } finally { db.close() }
    new Db(to).close()
  } catch (e) {
    removeDb(to)
    throw isDamaged(e) ? no('the file is damaged.') : e
  }
}

/**
 * Replaces what is in `db` by what is in the unpacked backup, all of it or nothing.
 * `fresh`: the database is a new one, made because the old one was lost or broken.
 */
export function applyBackup (db: Db, backup: string, fresh: boolean, recordingsDir: string) {
  const raw = db.raw
  raw.prepare('ATTACH ? AS bak').run(backup)
  raw.exec('PRAGMA foreign_keys = OFF')
  try {
    db.tx(() => {
      // Recordings are files on this computer: the list goes with the files, not with the backup
      const here = raw.prepare(
        'SELECT id, data, started, status FROM recordings'
      ).all() as { id: string, data: string, started: number, status: string }[]
      const theirs = new Set(tables(raw, 'bak'))
      for (const t of tables(raw)) {
        if (LEFT_OUT.has(t) || !theirs.has(t) || (t === 'sessions' && !fresh)) continue
        // (those both have: a version that is gone back to doesn't know what a later one added, nor a backup from it)
        const has = (db: string) =>
          (raw.prepare(`PRAGMA ${db}.table_info(${quoted(t)})`).all() as { name: string }[]).map((c) => c.name)
        const known = new Set(has('bak'))
        const cols = has('main').filter((c) => known.has(c)).map(quoted).join(', ')
        raw.exec(`DELETE FROM main.${quoted(t)}`)
        raw.exec(`INSERT INTO main.${quoted(t)} (${cols}) SELECT ${cols} FROM bak.${quoted(t)}`)
      }
      // Who is signed in stays as it is now: a backup must not bring back a sign-in that was ended
      raw.exec('DELETE FROM main.sessions WHERE user_id NOT IN (SELECT id FROM main.users)')
      dropLostRecordings(db, new Set(here.map((r) => r.id)), recordingsDir)
      for (const r of here) {
        db.run(
          'INSERT OR REPLACE INTO recordings (id, data, started, status) VALUES (?, ?, ?, ?)',
          r.id, r.data, r.started, r.status
        )
      }
      // Playlists and guides are read again: their contents are from another day, or left out
      for (const t of ['sources', 'epg_sources']) {
        raw.exec(`UPDATE main.${t} SET data = json_remove(data, '$.lastSync')`)
      }
    })
  } finally {
    raw.exec('PRAGMA foreign_keys = ON')
    raw.exec('DETACH bak')
  }
}

/** Recordings deleted since the backup stay deleted (but nothing is, if the folder itself can't be reached) */
function dropLostRecordings (db: Db, known: Set<string>, defaultDir: string) {
  const dir = db.kvGet<{ recordingsDir?: string }>('serverSettings')?.recordingsDir || defaultDir
  for (const r of db.all<{ id: string, data: string }>('SELECT id, data FROM recordings')) {
    const file = (JSON.parse(r.data) as { file?: string }).file
    if (known.has(r.id) || !file) continue
    const path = isAbsolute(file) ? file : join(dir, file)
    if (existsSync(isAbsolute(file) ? dirname(path) : dir) && !existsSync(path)) {
      db.run('DELETE FROM recordings WHERE id = ?', r.id)
    }
  }
}

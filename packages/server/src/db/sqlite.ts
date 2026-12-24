// SQLite through Node's built-in driver (node:sqlite): no native module to compile per OS,
// which keeps the Electron builds for Linux, macOS and Windows simple.
//
// The main thread and the import worker each open their own connection; WAL mode lets the
// worker write a big playlist while the main thread keeps answering the UI and serving streams.

import { createRequire } from 'node:module'
import type { DatabaseSync as DatabaseSyncT, StatementSync } from 'node:sqlite'
// Loaded at run time (not as a hoisted import) so the server can quiet Node's "experimental" notice first
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncT }
import { migrate } from './schema'

export type Row = Record<string, unknown>
type Param = null | number | bigint | string | NodeJS.ArrayBufferView

export class Db {
  readonly raw: DatabaseSyncT
  private cache = new Map<string, StatementSync>()

  constructor (path: string, opts: { migrate?: boolean } = {}) {
    this.raw = new DatabaseSync(path)
    this.raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 15000;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -32000;
    `)
    if (opts.migrate !== false) migrate(this)
  }

  stmt (sql: string): StatementSync {
    let s = this.cache.get(sql)
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s) }
    return s
  }

  all<T = Row> (sql: string, ...params: Param[]): T[] { return this.stmt(sql).all(...params) as T[] }
  get<T = Row> (sql: string, ...params: Param[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined
  }
  run (sql: string, ...params: Param[]) { return this.stmt(sql).run(...params) }
  exec (sql: string) { this.raw.exec(sql) }

  /** Runs fn in a transaction (nested calls join the outer one). */
  private depth = 0
  tx<T> (fn: () => T): T {
    if (this.depth > 0) return fn()
    // (counted only once it has begun: a database that stayed locked would leave every later one without its own)
    this.raw.exec('BEGIN IMMEDIATE')
    this.depth++
    try {
      const out = fn()
      this.raw.exec('COMMIT')
      return out
    } catch (e) {
      try { this.raw.exec('ROLLBACK') } catch { /* already rolled back */ }
      throw e
    } finally {
      this.depth--
    }
  }

  close () { this.cache.clear(); this.raw.close() }

  // ---- key/value + JSON-document tables

  kvGet<T> (key: string): T | undefined {
    const r = this.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)
    return r ? JSON.parse(r.value) as T : undefined
  }

  kvSet (key: string, value: unknown) {
    this.run(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key, JSON.stringify(value)
    )
  }

  /** Tables of the form (id TEXT PRIMARY KEY, data TEXT, …): whole objects stored as JSON. */
  docs<T extends { id: string }> (table: string) {
    return {
      all: (where = '', ...params: Param[]) =>
        this.all<{ data: string }>(`SELECT data FROM ${table} ${where}`, ...params).map((r) => JSON.parse(r.data) as T),
      get: (id: string) => {
        const r = this.get<{ data: string }>(`SELECT data FROM ${table} WHERE id = ?`, id)
        return r ? JSON.parse(r.data) as T : undefined
      },
      delete: (id: string) => { this.run(`DELETE FROM ${table} WHERE id = ?`, id) },
    }
  }
}

/** JSON column helpers */
export const j = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v))
export const pj = <T>(v: unknown): T | undefined => (typeof v === 'string' && v ? JSON.parse(v) as T : undefined)

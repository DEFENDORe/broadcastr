// What the imports share: how progress is told, rows written in batches, groups counted, the language filter,
// and taking out what a provider no longer has.

import { UNCATEGORIZED, type Source, type EpgSource, type ItemKind, type CatalogGroup } from '@broadcastr/core/types'
import { keepGroup, analyzeGroup, keepTitle, type FilterPrefs } from '@broadcastr/core/lib/contentFilter'
import { CHANNEL_COLS, MOVIE_COLS, SERIES_COLS, EPISODE_COLS } from '../db/rows'
import type { Db } from '../db/sqlite'
import { letOthers } from '../db/turns'

export interface Reporter {
  progress: (p: { phase: string, percent?: number, detail?: string }) => void
  /** Tables that just received data (clients refresh) */
  changed: (tables: string[]) => void
  patchSource: (patch: Partial<Source>) => void
}

export interface EpgReporter {
  progress: Reporter['progress']
  changed: Reporter['changed']
  patchEpg: (patch: Partial<EpgSource>) => void
}

export const BATCH = 2000
/** How long an import has the database to itself at a time (ms): whatever the server writes meanwhile waits */
export const A_TURN = 50
/** But no fewer rows than these: on a slow computer the turns themselves would be most of the work */
export const A_FEW = 64

/**
 * Does something with each of `rows`, as many in a transaction as fit in a turn, however slow the disk is, and lets
 * others write in between. `after`: what to do after each.
 */
export async function inTurns<T> (db: Db, rows: T[], each: (row: T) => void, after: () => unknown = letOthers) {
  for (let i = 0; i < rows.length;) {
    db.tx(() => {
      const until = performance.now() + A_TURN
      do each(rows[i++]); while (i < rows.length && (i % A_FEW || performance.now() < until))
    })
    await after()
  }
}
const ph = (cols: string) => cols.split(',').map(() => '?').join(', ')

export function upserts (db: Db) {
  return {
    channel: db.raw.prepare(`INSERT OR REPLACE INTO channels (${CHANNEL_COLS}) VALUES (${ph(CHANNEL_COLS)})`),
    movie: db.raw.prepare(`INSERT OR REPLACE INTO movies (${MOVIE_COLS}) VALUES (${ph(MOVIE_COLS)})`),
    // Keep extra (e.g. plot/poster filled in later from series info) when the provider has none
    series: db.raw.prepare(`INSERT INTO series (${SERIES_COLS}) VALUES (${ph(SERIES_COLS)})
      ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, name = excluded.name, grp = excluded.grp,
        poster = COALESCE(excluded.poster, series.poster), plot = COALESCE(excluded.plot, series.plot), rating = excluded.rating,
        year = COALESCE(excluded.year,
          CASE WHEN series.year GLOB '[12][0-9][0-9][0-9]' THEN series.year END), series_id = excluded.series_id, added = excluded.added`),
    episode: db.raw.prepare(`INSERT OR REPLACE INTO episodes (${EPISODE_COLS}) VALUES (${ph(EPISODE_COLS)})`),
    group: db.raw.prepare(
      'INSERT OR REPLACE INTO groups (id, source_id, kind, name, count, sort) VALUES (?, ?, ?, ?, ?, ?)'
    ),
  }
}

/** Collects groups with counts; written periodically. */
export class GroupCollector {
  private groups = new Map<string, { id: string, kind: ItemKind, name: string, count: number, order: number }>()
  private order = 0
  constructor (private sourceId: string) {}
  add (kind: ItemKind, name: string, n = 1) {
    const id = `${this.sourceId}:${kind}:${name}`
    let g = this.groups.get(id)
    if (!g) {
      g = { id, kind, name, count: 0, order: name === UNCATEGORIZED ? 1e9 : this.order++ }
      this.groups.set(id, g)
    }
    g.count += n
  }
  ensure (kind: ItemKind, name: string, order: number) {
    const id = `${this.sourceId}:${kind}:${name}`
    if (!this.groups.has(id)) this.groups.set(id, { id, kind, name, count: 0, order })
  }
  /** The list of this kind didn't come: its groups stay as they were, like what is in them */
  keep (db: Db, kind: ItemKind) {
    for (const g of db.all<{ id: string, name: string, count: number, sort: number }>(
      'SELECT id, name, count, sort FROM groups WHERE source_id = ? AND kind = ?', this.sourceId, kind
    )) this.groups.set(g.id, { id: g.id, kind, name: g.name, count: g.count, order: g.sort })
  }
  /**
   * Before the end only where there is more than was known: a group that is read again has as many as the last time
   * until all are counted. Set to what was counted so far, most had nothing in them for a while and left the list,
   * the one somebody was looking at too.
   */
  flush (db: Db, final = false) {
    const st = final ? upserts(db).group : db.raw.prepare(
      `INSERT INTO groups (id, source_id, kind, name, count, sort) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET count = MAX(count, excluded.count), sort = excluded.sort`
    )
    db.tx(() => {
      if (final) db.run('DELETE FROM groups WHERE source_id = ?', this.sourceId)
      for (const g of this.groups.values()) {
        if (g.count > 0) st.run(g.id, this.sourceId, g.kind, g.name, g.count, g.order)
      }
    })
  }
  count (kind: ItemKind) {
    let n = 0
    for (const g of this.groups.values()) if (g.kind === kind) n += g.count
    return n
  }
}

/** Applies the smart filter per group (decided once per group) and records the group catalog. */
export class GroupFilter {
  private decisions = new Map<string, boolean>()
  private counts = new Map<string, { count: number, kind?: string }>()
  skipped = 0
  constructor (private prefs: FilterPrefs | undefined) {}
  group (name: string, kind?: string) {
    const key = kind ? kind + '\u0000' + name : name
    let d = this.decisions.get(key)
    if (d === undefined) {
      d = !this.prefs || keepGroup(name, analyzeGroup(name), this.prefs)
      this.decisions.set(key, d)
    }
    return d
  }
  count (name: string, kind?: string, n = 1) {
    const key = kind ? kind + '\u0000' + name : name
    const c = this.counts.get(key)
    if (c) c.count += n; else this.counts.set(key, { count: n, kind })
  }
  title (t: string) { return !this.prefs || keepTitle(t, this.prefs) }
  catalog (): CatalogGroup[] {
    return [...this.counts].map(([key, v]) => {
      const name = v.kind ? key.slice(v.kind.length + 1) : key
      return { name, count: v.count, kind: v.kind, kept: this.group(name, v.kind) }
    }).sort((a, b) => b.count - a.count)
  }
}

export const activeFilter = (source: Source) =>
  source.filter?.enabled || Object.keys(source.filter?.overrides ?? {}).length ? source.filter : undefined

/**
 * Has this source any of these? A provider in trouble may answer properly, with a list that has nothing in it. Taken
 * at its word, everything of it was deleted, and what was booked on its channels then failed.
 */
export const hasAny = (db: Db, table: 'channels' | 'movies' | 'series', sourceId: string) =>
  !!db.get(`SELECT 1 FROM ${table} WHERE source_id = ? LIMIT 1`, sourceId)

/** Removes rows of a source that weren't seen in this import. */
export async function prune (
  db: Db,
  table: 'channels' | 'movies' | 'series',
  sourceId: string,
  seen: { has: (id: string) => boolean }
) {
  const ids = db.all<{ id: string }>(`SELECT id FROM ${table} WHERE source_id = ?`, sourceId)
    .map((r) => r.id)
    .filter((id) => !seen.has(id))
  if (!ids.length) return
  const del = db.raw.prepare(`DELETE FROM ${table} WHERE id = ?`)
  const delEps = table === 'series' ? db.raw.prepare('DELETE FROM episodes WHERE series_key = ?') : null
  await inTurns(db, ids, (id) => { del.run(id); delEps?.run(id) })
}

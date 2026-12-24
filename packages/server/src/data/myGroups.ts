// Groups an admin made, beside the provider's own: a name and the channels, movies or shows put in it. They are
// part of the server's lineup, for everybody and for other apps, and are listed above the provider's groups
// (data/queries.ts lists what is in one). Only Favourites are a profile's own.

import { randomBytes } from 'node:crypto'
import type { ItemKind } from '@broadcastr/core/types'
import type { MyGroup, MyGroupItems } from '@broadcastr/core/prefs'
import type { App } from '../app'
import { HttpError } from '../http/router'

/** Nobody needs more: a list this long is no easier to find things in than the provider's */
const MOST_GROUPS = 60
const MOST_ITEMS = 2000
const KINDS: Record<string, string> = { live: 'channels', movie: 'movies', series: 'series' }

export class MyGroups {
  constructor (private app: App) {}
  private get db () { return this.app.db }

  private changed (kind: string) { this.app.changed(['mygroups', 'groups', KINDS[kind]]) }

  private name (name: unknown) {
    const n = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
    if (!n) throw new HttpError(400, 'Give the group a name.')
    return n
  }

  private own (id: string) {
    const g = this.db.get<{ id: string, kind: ItemKind, name: string }>(
      'SELECT id, kind, name FROM guide_groups WHERE id = ?', id
    )
    if (!g) throw new HttpError(404, 'That group is no longer there.')
    return g
  }

  /**
   * The groups of one kind, in the order they were made, with how many of what is in each is still
   * there. `having`: also whether any of these is in it.
   */
  list (kind: ItemKind, having: string[] = []): MyGroup[] {
    const table = KINDS[kind]
    if (!table) return []
    const marks = having.map(() => '?').join(',')
    return this.db.all<{ id: string, name: string, count: number, has: number }>(
      `SELECT g.id, g.name,
        (SELECT COUNT(*) FROM guide_group_items i JOIN ${table} x ON x.id = i.item_id WHERE i.group_id = g.id) AS count,
        ${having.length
          ? `EXISTS (SELECT 1 FROM guide_group_items i WHERE i.group_id = g.id AND i.item_id IN (${marks}))`
          : '0'} AS has
      FROM guide_groups g WHERE g.kind = ? ORDER BY g.sort, g.rowid`,
      ...having, kind
    ).map((g) => ({ id: g.id, name: g.name, count: g.count, ...(g.has ? { has: true } : {}) }))
  }

  create (kind: ItemKind, name: unknown, items: string[] = []): string {
    if (!KINDS[kind]) throw new HttpError(400, 'A group is of channels, movies or shows.')
    const n = this.name(name)
    const have = this.db.get<{ c: number }>('SELECT COUNT(*) c FROM guide_groups WHERE kind = ?', kind)
    if ((have?.c ?? 0) >= MOST_GROUPS) throw new HttpError(400, `That is as many groups as there can be (${MOST_GROUPS}).`)
    const id = randomBytes(6).toString('hex')
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO guide_groups (id, kind, name, sort) VALUES (?, ?, ?, ?)', id, kind, n, Date.now()
      )
      this.put(id, items)
    })
    this.changed(kind)
    return id
  }

  rename (id: string, name: unknown) {
    const g = this.own(id)
    this.db.run('UPDATE guide_groups SET name = ? WHERE id = ?', this.name(name), id)
    this.changed(g.kind)
  }

  remove (id: string) {
    const g = this.own(id)
    this.db.run('DELETE FROM guide_groups WHERE id = ?', id)
    this.changed(g.kind)
  }

  private put (id: string, items: string[]) {
    const room = MOST_ITEMS - (this.db.get<{ c: number }>(
      'SELECT COUNT(*) c FROM guide_group_items WHERE group_id = ?', id
    )?.c ?? 0)
    // (each a moment after the last, so that they stay in the order they were given)
    const now = Date.now()
    items.slice(0, Math.max(0, room)).forEach((item, i) => this.db.run(
      'INSERT OR IGNORE INTO guide_group_items (group_id, item_id, added) VALUES (?, ?, ?)', id, item, now + i
    ))
  }

  /** Put these in the group, or take them out */
  set (id: string, items: string[], on: boolean) {
    const g = this.own(id)
    this.db.tx(() => {
      if (on) this.put(id, items)
      else for (const item of items) this.db.run('DELETE FROM guide_group_items WHERE group_id = ? AND item_id = ?', id, item)
    })
    this.changed(g.kind)
  }

  /** What is in one, in the order it was put there: for whoever edits it */
  items (id: string): MyGroupItems {
    const g = this.own(id)
    const table = KINDS[g.kind]
    const about = g.kind === 'live' ? 'x.logo AS picture, x.grp AS about' : 'x.poster AS picture, x.year AS about'
    return {
      id: g.id,
      kind: g.kind,
      name: g.name,
      items: this.db.all<{ id: string, name: string, picture: string | null, about: string | null }>(
        `SELECT x.id, x.name, ${about} FROM guide_group_items i JOIN ${table} x ON x.id = i.item_id
        WHERE i.group_id = ? ORDER BY i.added, i.rowid`,
        id
      ).map((x) => ({ id: x.id, name: x.name, picture: x.picture ?? undefined, about: x.about ?? undefined })),
    }
  }
}

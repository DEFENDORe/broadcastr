// Groups somebody made themselves, beside Favourites: a name and the channels, movies or shows put in it. They
// belong to a profile, and are listed above the provider's own groups (data/queries.ts lists what is in one).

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

  private changed (userId: string, kind: string) {
    const tables = ['mygroups', KINDS[kind]]
    for (const t of tables) this.app.versions[`${t}:${userId}`] = (this.app.versions[`${t}:${userId}`] || 0) + 1
    this.app.events.send({ type: 'changed', tables }, userId)
  }

  private name (name: unknown) {
    const n = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
    if (!n) throw new HttpError(400, 'Give the group a name.')
    return n
  }

  /** One of this profile's groups, or nothing: nobody reaches another profile's by knowing its id */
  private own (userId: string, id: string) {
    const g = this.db.get<{ id: string, kind: ItemKind, name: string }>(
      'SELECT id, kind, name FROM my_groups WHERE id = ? AND user_id = ?', id, userId
    )
    if (!g) throw new HttpError(404, 'That group is no longer there.')
    return g
  }

  /**
   * A profile's groups of one kind, in the order they were made, with how many of what is in each is still
   * there. `having`: also whether any of these is in it.
   */
  list (userId: string, kind: ItemKind, having: string[] = []): MyGroup[] {
    const table = KINDS[kind]
    if (!table) return []
    const marks = having.map(() => '?').join(',')
    return this.db.all<{ id: string, name: string, count: number, has: number }>(
      `SELECT g.id, g.name,
        (SELECT COUNT(*) FROM my_group_items i JOIN ${table} x ON x.id = i.item_id WHERE i.group_id = g.id) AS count,
        ${having.length
          ? `EXISTS (SELECT 1 FROM my_group_items i WHERE i.group_id = g.id AND i.item_id IN (${marks}))`
          : '0'} AS has
      FROM my_groups g WHERE g.user_id = ? AND g.kind = ? ORDER BY g.sort, g.rowid`,
      ...having, userId, kind
    ).map((g) => ({ id: g.id, name: g.name, count: g.count, ...(g.has ? { has: true } : {}) }))
  }

  create (userId: string, kind: ItemKind, name: unknown, items: string[] = []): string {
    if (!KINDS[kind]) throw new HttpError(400, 'A group is of channels, movies or shows.')
    const n = this.name(name)
    const have = this.db.get<{ c: number }>('SELECT COUNT(*) c FROM my_groups WHERE user_id = ? AND kind = ?', userId, kind)
    if ((have?.c ?? 0) >= MOST_GROUPS) throw new HttpError(400, `That is as many groups as there can be (${MOST_GROUPS}).`)
    const id = randomBytes(6).toString('hex')
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO my_groups (id, user_id, kind, name, sort) VALUES (?, ?, ?, ?, ?)', id, userId, kind, n, Date.now()
      )
      this.put(id, items)
    })
    this.changed(userId, kind)
    return id
  }

  rename (userId: string, id: string, name: unknown) {
    const g = this.own(userId, id)
    this.db.run('UPDATE my_groups SET name = ? WHERE id = ?', this.name(name), id)
    this.changed(userId, g.kind)
  }

  remove (userId: string, id: string) {
    const g = this.own(userId, id)
    this.db.run('DELETE FROM my_groups WHERE id = ?', id)
    this.changed(userId, g.kind)
  }

  private put (id: string, items: string[]) {
    const room = MOST_ITEMS - (this.db.get<{ c: number }>(
      'SELECT COUNT(*) c FROM my_group_items WHERE group_id = ?', id
    )?.c ?? 0)
    // (each a moment after the last, so that they stay in the order they were given)
    const now = Date.now()
    items.slice(0, Math.max(0, room)).forEach((item, i) => this.db.run(
      'INSERT OR IGNORE INTO my_group_items (group_id, item_id, added) VALUES (?, ?, ?)', id, item, now + i
    ))
  }

  /** Put these in the group, or take them out */
  set (userId: string, id: string, items: string[], on: boolean) {
    const g = this.own(userId, id)
    this.db.tx(() => {
      if (on) this.put(id, items)
      else for (const item of items) this.db.run('DELETE FROM my_group_items WHERE group_id = ? AND item_id = ?', id, item)
    })
    this.changed(userId, g.kind)
  }

  /** What is in one, in the order it was put there: for whoever edits it */
  items (userId: string, id: string): MyGroupItems {
    const g = this.own(userId, id)
    const table = KINDS[g.kind]
    const about = g.kind === 'live' ? 'x.logo AS picture, x.grp AS about' : 'x.poster AS picture, x.year AS about'
    return {
      id: g.id,
      kind: g.kind,
      name: g.name,
      items: this.db.all<{ id: string, name: string, picture: string | null, about: string | null }>(
        `SELECT x.id, x.name, ${about} FROM my_group_items i JOIN ${table} x ON x.id = i.item_id
        WHERE i.group_id = ? ORDER BY i.added, i.rowid`,
        id
      ).map((x) => ({ id: x.id, name: x.name, picture: x.picture ?? undefined, about: x.about ?? undefined })),
    }
  }

  /** Everything of a profile's, for its backup file */
  export (userId: string) {
    return this.db.all<{ id: string, kind: ItemKind, name: string }>(
      'SELECT id, kind, name FROM my_groups WHERE user_id = ? ORDER BY sort, rowid', userId
    ).map((g) => ({
      kind: g.kind,
      name: g.name,
      items: this.db.all<{ item_id: string }>(
        'SELECT item_id FROM my_group_items WHERE group_id = ? ORDER BY added, rowid', g.id
      ).map((r) => r.item_id),
    }))
  }

  /** … and putting them back: a group of that name gets what it hasn't got */
  import (userId: string, groups: unknown) {
    if (!Array.isArray(groups)) return
    for (const g of groups.slice(0, MOST_GROUPS) as { kind?: ItemKind, name?: unknown, items?: unknown }[]) {
      if (!g || !KINDS[g.kind ?? ''] || typeof g.name !== 'string') continue
      const items = Array.isArray(g.items) ? g.items.filter((x): x is string => typeof x === 'string') : []
      const same = this.list(userId, g.kind!).find((x) => x.name === g.name)
      if (same) this.set(userId, same.id, items, true)
      else this.create(userId, g.kind!, g.name, items)
    }
  }
}

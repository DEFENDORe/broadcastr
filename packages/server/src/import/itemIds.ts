// The ids of a playlist's items. An item goes by its address (hashed), as a playlist says nothing else that is
// its alone. But the address has the login in it: with a new password, or a provider that moved to another host,
// every one of them is another, and favourites, locks, progress, recordings and chosen guides would all point at
// nothing. So once the list is read, an item that is new takes over the id of one that is gone, if they are
// plainly the same thing. From then on the row says which id goes with that address.

import { hash } from '@broadcastr/core/lib/util'
import type { Db } from '../db/sqlite'
import { BATCH } from './shared'

type Table = 'channels' | 'movies' | 'episodes'
interface Row { id: string, url: string | null, about: string }

/** What has to be the same, besides the last part of the address, and what of a source is in which table */
const ABOUT = {
  channels: "name || char(0) || grp || char(0) || COALESCE(tvg_id, '')",
  movies: 'name || char(0) || grp',
  episodes: "series_key || char(0) || season || char(0) || episode || char(0) || title",
}
const OF_SOURCE = {
  channels: 'source_id = ?',
  movies: 'source_id = ?',
  episodes: 'series_key IN (SELECT id FROM series WHERE source_id = ?)',
}

/** The last part of an address: the number of the stream, as a rule, with neither host nor login */
const tail = (url: string | null) => /([^/?#]*)\/*(?:[?#]|$)/.exec((url ?? '').replace(/^[a-z]+:\/\//i, ''))?.[1] ?? ''

export class ItemIds {
  /** Those seen in this import, with their addresses */
  readonly seen = new Map<string, string>()
  /** What was there before */
  private before = new Set<string>()
  /** Addresses that go with another id than the one made from them */
  private given = new Map<string, string>()

  constructor (private db: Db, private table: Table, private sourceId: string) {
    for (const r of this.rows()) {
      this.before.add(r.id)
      if (r.url && !r.id.endsWith(':' + hash(r.url))) this.given.set(r.url, r.id)
    }
  }

  private rows (): Iterable<Row> {
    const { table } = this
    return this.db.raw.prepare(`SELECT id, url, ${ABOUT[table]} AS about FROM ${table} WHERE ${OF_SOURCE[table]}`)
      .iterate(this.sourceId) as unknown as Iterable<Row>
  }

  /** The id of the item at this address; undefined when the playlist has had it already */
  take (prefix: string, url: string): string | undefined {
    const made = `${prefix}:${hash(url)}`
    let id = this.given.get(url) ?? made
    // Another item took this id over, and now its old address is back as well
    if (this.seen.has(id) && this.seen.get(id) !== url) id = made + '+'
    if (this.seen.has(id)) return undefined
    this.seen.set(id, url)
    return id
  }

  /** Once everything is written: items with a new address get the id they had. Before what is gone is taken out. */
  carryOver () {
    const gone: Row[] = [], fresh: Row[] = []
    if (!this.before.size) return
    for (const r of this.rows()) {
      if (!this.seen.has(r.id)) gone.push({ ...r })
      else if (!this.before.has(r.id)) fresh.push({ ...r })
    }
    const same: [string, string][] = []
    const match = (key: (r: Row) => string) => {
      const was = byKey(gone, key), now = byKey(fresh, key)
      for (const [k, olds] of was) {
        const news = now.get(k)
        // (more of one than of the other: there is no telling which is which)
        if (news?.length !== olds.length) continue
        olds.forEach((o, i) => { same.push([o.id, news[i].id]); olds[i].about = news[i].about = '' })
      }
    }
    match((r) => r.about && `${r.about}\u0000${tail(r.url)}`)
    match((r) => r.about)
    const del = this.db.raw.prepare(`DELETE FROM ${this.table} WHERE id = ?`)
    const rename = this.db.raw.prepare(`UPDATE ${this.table} SET id = ? WHERE id = ?`)
    for (let i = 0; i < same.length; i += BATCH) {
      this.db.tx(() => {
        for (const [old, made] of same.slice(i, i + BATCH)) {
          del.run(old)
          rename.run(old, made)
          this.seen.set(old, this.seen.get(made)!)
          this.seen.delete(made)
        }
      })
    }
  }
}

function byKey (rows: Row[], key: (r: Row) => string) {
  const out = new Map<string, Row[]>()
  for (const r of rows) {
    const k = key(r)
    if (!k) continue
    const list = out.get(k)
    if (list) list.push(r); else out.set(k, [r])
  }
  return out
}

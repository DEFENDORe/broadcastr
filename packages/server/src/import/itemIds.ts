// The ids of a playlist's items. An item goes by its address (hashed), as a playlist says nothing else that is
// its alone. But the address has the login in it: with a new password, or a provider that moved to another host,
// every one of them is another, and favourites, locks, progress, recordings and chosen guides would all point at
// nothing. So once the list is read, an item that is new takes over the id of one that is gone, if they are
// plainly the same thing. From then on the row says which id goes with that address.
//
// What is new is settled before any of it is written (m3u.ts keeps a list that is read again until it is all here).
// Written as it came, a download that broke off left half the items under new ids: the next time those were no
// longer new, never got their old ones, and whatever pointed at them pointed at nothing for good.

import { hash } from '@broadcastr/core/lib/util'
import type { Channel, Episode, Movie } from '@broadcastr/core/types'
import type { Db } from '../db/sqlite'

type Table = 'channels' | 'movies' | 'episodes'
interface Row { id: string, url?: string | null, about: string }

/** What has to be the same, besides the last part of the address, and what of a source is in which table */
const ABOUT = {
  channels: 'name, grp, tvg_id',
  movies: 'name, grp',
  episodes: 'series_key, season, episode, title',
}
/** The same of an item that was read just now */
const aboutOf = {
  channels: (x: Channel) => [x.name, x.group, x.tvgId],
  movies: (x: Movie) => [x.name, x.group],
  episodes: (x: Episode) => [x.seriesKey, x.season, x.episode, x.title],
}
interface Items { channels: Channel, movies: Movie, episodes: Episode }
const about = (parts: unknown[]) => parts.map((p) => p ?? '').join('\u0000')
const OF_SOURCE = {
  channels: 'source_id = ?',
  movies: 'source_id = ?',
  episodes: 'series_key IN (SELECT id FROM series WHERE source_id = ?)',
}

/** The last part of an address: the number of the stream, as a rule, with neither host nor login */
export const tail = (url: string | null | undefined) =>
  /([^/?#]*)\/*(?:[?#]|$)/.exec((url ?? '').replace(/^[a-z]+:\/\//i, ''))?.[1] ?? ''

export class ItemIds<T extends Table = Table> {
  /** Those seen in this import, with their addresses */
  readonly seen = new Map<string, string>()
  /** What was there before */
  private before = new Set<string>()
  /** Addresses that go with another id than the one made from them */
  private given = new Map<string, string>()

  constructor (private db: Db, private table: T, private sourceId: string) {
    for (const r of this.rows()) {
      this.before.add(r.id)
      if (r.url && !r.id.endsWith(':' + hash(r.url))) this.given.set(r.url, r.id)
    }
  }

  /** Is there anything of this source from before? */
  get any () { return this.before.size > 0 }

  private* rows (): Iterable<Row> {
    const { table } = this
    for (const r of this.db.raw.prepare(`SELECT id, url, ${ABOUT[table]} FROM ${table} WHERE ${OF_SOURCE[table]}`)
      .iterate(this.sourceId) as unknown as Iterable<Record<string, unknown>>) {
      const { id, url, ...rest } = r
      yield { id: id as string, url: url as string | null, about: about(Object.values(rest)) }
    }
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

  /** Its show turned out to be one there was before (showIds.ts): the id it has there */
  move (prefix: string, item: { id: string, url?: string }) {
    if (!item.url || !this.seen.delete(item.id)) return
    const was = item.id
    item.id = this.take(prefix, item.url) ?? was
    this.seen.set(item.id, item.url)
  }

  /** Once the whole list is here, before it is written: items with a new address get the id they had */
  carryOver (items: Items[T][]) {
    if (!this.before.size) return
    const gone: Row[] = [], fresh: (Row & { item: Items[T] })[] = []
    for (const r of this.rows()) if (!this.seen.has(r.id)) gone.push(r)
    if (!gone.length) return
    const of = aboutOf[this.table] as (x: Items[T]) => unknown[]
    for (const item of items) {
      if (!this.before.has(item.id)) fresh.push({ id: item.id, url: item.url, about: about(of(item)), item })
    }
    const match = (key: (r: Row) => string) => {
      const was = byKey(gone, key), now = byKey(fresh, key)
      for (const [k, olds] of was) {
        const news = now.get(k)
        // (more of one than of the other: there is no telling which is which)
        if (news?.length !== olds.length) continue
        olds.forEach((old, i) => {
          const made = news[i]
          this.seen.set(old.id, this.seen.get(made.id)!)
          this.seen.delete(made.id)
          made.item.id = old.id
          old.about = made.about = ''
        })
      }
    }
    match((r) => r.about && `${r.about}\u0000${tail(r.url)}`)
    match((r) => r.about)
  }
}

function byKey<R extends Row> (rows: R[], key: (r: Row) => string) {
  const out = new Map<string, R[]>()
  for (const r of rows) {
    const k = key(r)
    if (!k) continue
    const list = out.get(k)
    if (list) list.push(r); else out.set(k, [r])
  }
  return out
}

// What kind of programme a title is, for the guides that don't say: many have no categories at all, while another
// guide here has the same shows with theirs. What TMDB said of a title (data/kinds.ts) is used where none does.

import { setTimeout as sleep } from 'node:timers/promises'
import {
  agreed, kindKey, kindOfTitle, longEnough, nothingOn, type Kind,
} from '@broadcastr/core/lib/genre'
import type { Db } from '../db/sqlite'
import { BATCH } from './shared'

const MINUTE = 60_000

export class KnownKinds {
  private kinds = new Map<string, Kind>()

  constructor (db: Db) {
    // (a programme's `cat` is its guide's first category: without one, its kind was worked out and is no witness)
    const votes = new Map<string, Map<Kind, number>>()
    for (const r of db.stmt(
      'SELECT title, genre, count(*) n FROM programmes WHERE cat IS NOT NULL AND genre IS NOT NULL GROUP BY title, genre'
    ).iterate() as Iterable<{ title: string, genre: Kind, n: number }>) {
      const key = kindKey(r.title)
      if (!key) continue
      let v = votes.get(key)
      if (!v) votes.set(key, v = new Map())
      v.set(r.genre, (v.get(r.genre) ?? 0) + r.n)
    }
    for (const r of db.stmt("SELECT id, data FROM tmdb WHERE id >= 'kind:' AND id < 'kind;'").iterate() as
      Iterable<{ id: string, data: string }>) {
      const { kind } = JSON.parse(r.data) as { kind?: Kind }
      if (kind) this.kinds.set(r.id.slice(5), kind)
    }
    for (const [key, v] of votes) {
      const kind = agreed(v)
      if (kind) this.kinds.set(key, kind)
    }
  }

  of (title: string, start: number, stop: number): Kind | undefined {
    if (nothingOn(title)) return undefined
    const kind = this.kinds.get(kindKey(title))
    return kind && longEnough(kind, (stop - start) / MINUTE) ? kind : kindOfTitle(title)
  }
}

/** Once a guide is in: what it says of its titles is news to the others. Returns how many it was for. */
export async function shareKinds (db: Db): Promise<number> {
  const known = new KnownKinds(db)
  const change: [Kind, number][] = []
  for (const r of db.stmt(
    'SELECT id, title, start, stop, genre FROM programmes WHERE cat IS NULL OR genre IS NULL'
  ).iterate() as Iterable<{ id: number, title: string, start: number, stop: number, genre: string | null }>) {
    const kind = known.of(r.title, r.start, r.stop)
    if (kind && kind !== r.genre) change.push([kind, r.id])
  }
  const set = db.stmt('UPDATE programmes SET genre = ? WHERE id = ?')
  for (let i = 0; i < change.length; i += BATCH) {
    db.tx(() => { for (const c of change.slice(i, i + BATCH)) set.run(...c) })
    await sleep(15)
  }
  return change.length
}

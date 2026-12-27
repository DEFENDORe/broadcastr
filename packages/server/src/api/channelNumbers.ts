// The numbers the HDHomeRun tuner's channels go by. Plex, Jellyfin and Emby know a channel by its number and nothing
// else: were it another after an import, or because a group was moved, they would record the wrong channel. So a
// number, once given, stays with its channel.

import type { Db } from '../db/sqlite'

/** Which channels the tuner of 0.2.0 had, where an admin had chosen: some profile's, or only its favourites */
export interface OldTuner { userId?: string, favorites?: boolean }

/**
 * 0.2.0 had settings for whose channels the tuner showed. It has every channel now, but those it showed must keep the
 * numbers they had: what was chosen is remembered before the settings are first saved without it, until the numbers
 * are given (hdhr.ts). Called when the server starts.
 */
export function rememberOldTuner (db: Db) {
  const st = db.kvGet<{ hdhrEnabled?: boolean, hdhrUserId?: string, hdhrFavoritesOnly?: boolean }>('serverSettings')
  if (!st?.hdhrUserId && !st?.hdhrFavoritesOnly) return
  if (db.kvGet('hdhrNumbers') || db.kvGet('hdhrWas')) return
  db.kvSet('hdhrWas', { userId: st.hdhrUserId || undefined, favorites: !!st.hdhrFavoritesOnly } satisfies OldTuner)
  if (st.hdhrEnabled) db.kvSet('hdhrTell', true)
}

/** What an admin is told of it, once */
export function oldTunerNotice (db: Db) {
  if (!db.kvGet('hdhrTell')) return undefined
  return {
    kind: 'info' as const,
    text: 'The HDHomeRun tuner now has every channel of the lineup, no longer only the ones chosen for it, and groups for adults are among them. Lock or leave out what your media server shouldn’t have: Settings → IPTV Manager.',
    told: () => { db.run("DELETE FROM kv WHERE key = 'hdhrTell'") },
  }
}

/** A channel as it is listed, with the ids of its other versions (HD, SD …) */
interface Numbered { id: string, num?: number, variants?: { id: string }[] }

/**
 * Gives every channel of the list that has no number one, in `given` (id → number). Its provider's, if nobody has
 * that (every playlist counts from 1), else `own`. Returns whether anything changed.
 */
export function numberChannels (list: Numbered[], given: Map<string, number>, own: (id: string) => number): boolean {
  const listed = new Set(list.map((c) => c.id))
  const taken = new Set(given.values())
  let changed = false
  const give = (id: string, n: number) => { given.set(id, n); taken.add(n); changed = true }
  const without = list.filter((c) => {
    if (given.has(c.id)) return false
    // Another of its versions stood for the channel until now: the number goes with the channel
    const before = c.variants?.find((v) => given.has(v.id) && !listed.has(v.id))
    if (!before) return true
    const n = given.get(before.id)!
    given.delete(before.id)
    give(c.id, n)
    return false
  })
  const left = without.filter((c) => {
    if (c.num === undefined || taken.has(c.num)) return true
    give(c.id, c.num)
    return false
  })
  for (const c of left) {
    let n = own(c.id)
    while (taken.has(n)) n += 10_000
    give(c.id, n)
  }
  return changed
}

// When a file's name is read better than before, it may turn out to be of another show ("Severance S02" is a season
// of "Severance"), and a show goes by its name. What people have of it must go with it: how far they are, what they
// have seen, favourites, the groups it is in, the match somebody chose, its number in other apps. All of it moves in
// one transaction, before a scan reads anything, so a scan that is broken off leaves nothing half way.

import { normTitle } from '@broadcastr/core/lib/tmdb'
import type { Art } from '@broadcastr/core/lib/artInfo'
import type { Db } from '../db/sqlite'

/** An episode's file: the id it had and the one it gets. An episode's id begins with its show's. */
export interface Move { path: string, from: string, to: string, show: { title: string, year?: string } }

export const showIdOf = (episodeId: string) => episodeId.slice(0, episodeId.lastIndexOf(':'))
const keyOf = (e: { season: number, episode: number }) => `${e.season}x${e.episode}`
interface Followed {
  id: string
  known: string[]
  news: { season: number, episode: number, last?: number, found: number }[]
  looked: number
}

const followedOf = (db: Db, id: string) => {
  const r = db.get<{ data: string }>('SELECT data FROM followed WHERE id = ?', id)
  return r ? JSON.parse(r.data) as Followed : undefined
}
const follow = (db: Db, f: Followed) =>
  db.run('INSERT OR REPLACE INTO followed (id, data) VALUES (?, ?)', f.id, JSON.stringify(f))

/**
 * An episode that was there already has another number now: that is no new episode, so nobody is told of one
 * (data/newEpisodes.ts knows a show's episodes by their numbers).
 */
export function renumbered (
  db: Db, show: string, was: { season: number, episode: number },
  is: { season: number, episode: number, last?: number }
) {
  const f = followedOf(db, show)
  if (!f || keyOf(was) === keyOf(is)) return
  follow(db, {
    ...f,
    known: [...new Set([...f.known, keyOf(is)])],
    news: f.news.map((n) => keyOf(n) === keyOf(was)
      ? { ...n, season: is.season, episode: is.episode, last: is.last } : n),
  })
}

/** `keepMatch`: also a match nobody chose, as there is no TMDB to find another with */
export function carryOver (db: Db, libraryId: string, moves: Move[], keepMatch: boolean) {
  if (!moves.length) return
  /** Where the episodes of each show went, and what those shows are called */
  const went = new Map<string, Map<string, Move['show']>>()
  db.tx(() => {
    for (const { path, from, to, show } of moves) {
      const old = showIdOf(from), now = showIdOf(to)
      const targets = went.get(old) ?? new Map<string, Move['show']>()
      went.set(old, targets.set(now, show))
      db.run('UPDATE library_files SET item_id = ? WHERE library_id = ? AND path = ?', to, libraryId, path)
      db.run('UPDATE OR REPLACE episodes SET id = ?, series_key = ? WHERE id = ?', to, now, from)
      db.run('UPDATE OR IGNORE progress SET item_id = ? WHERE item_id = ?', to, from)
      db.run('DELETE FROM progress WHERE item_id = ?', from)
      db.run('UPDATE OR IGNORE out_ids SET item_id = ? WHERE item_id = ?', to, from)
      db.run('DELETE FROM probes WHERE id = ?', from)
    }
    // (in one go for all: there is no index by what was watched)
    const ids = new Map(moves.map((m) => [m.from, m.to]))
    for (const p of db.all<{ id: string, item_id: string }>("SELECT id, item_id FROM plays WHERE kind = 'episode'")) {
      const to = ids.get(p.item_id)
      if (to) db.run('UPDATE plays SET item_id = ?, group_id = ? WHERE id = ?', to, showIdOf(to), p.id)
    }
    for (const [old, targets] of went) showMoved(db, old, targets, keepMatch)
  })
}

function showMoved (db: Db, old: string, targets: Map<string, Move['show']>, keepMatch: boolean) {
  const left = db.get('SELECT 1 FROM episodes WHERE series_key = ? LIMIT 1', old)
  const row = db.get<{ data: string }>('SELECT data FROM art WHERE id = ?', old)
  const art = row && JSON.parse(row.data) as Art
  // One folder of several shows, given a match by hand: it is the one called that, else all of them as before
  const chosenTitle = normTitle(art?.title ?? '')
  const called = [...targets].filter(([, s]) => chosenTitle && normTitle(s.title) === chosenTitle).map(([id]) => id)
  const was = followedOf(db, old)
  for (const [id, { title, year }] of targets) {
    db.run(
      `INSERT OR IGNORE INTO series (id, source_id, name, grp, poster, plot, rating, year, added, extra)
       SELECT ?, source_id, ?, grp, NULL, NULL, NULL, ?, added, NULL FROM series WHERE id = ?`,
      id, title, year ?? null, old
    )
    db.run(
      `INSERT OR IGNORE INTO favorites (user_id, item_id, kind, added, seen)
       SELECT user_id, ?, kind, added, seen FROM favorites WHERE item_id = ?`, id, old
    )
    db.run(
      `INSERT OR IGNORE INTO guide_group_items (group_id, item_id, added)
       SELECT group_id, ?, added FROM guide_group_items WHERE item_id = ?`, id, old
    )
    // (its number in other apps stays that of the first; another gets one of its own when it is asked for)
    if (!left) db.run('UPDATE OR IGNORE out_ids SET item_id = ? WHERE item_id = ?', id, old)
    if (art) {
      const has = db.get<{ data: string }>('SELECT data FROM art WHERE id = ?', id)
      const its = has && JSON.parse(has.data) as Art
      const chosen = art.manual !== undefined && (!called.length || called.includes(id))
      const next: Art | undefined = its?.manual !== undefined ? undefined
        : chosen ? { ...art, id }
        : its ? undefined
        : keepMatch && targets.size === 1 ? { ...art, id }
        // (without its age rating a kids profile would lose it, or see it, until TMDB was asked again)
        : art.cert ? { id, cert: art.cert } : undefined
      if (next) db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', id, JSON.stringify(next))
    }
    // What it has already is no news, whether it was followed under its old name or under this one
    const f = followedOf(db, id) ?? (was && { ...was, id, known: [], news: targets.size === 1 ? was.news : [] })
    if (f) {
      const have = db.all<{ season: number, episode: number }>(
        'SELECT season, episode FROM episodes WHERE series_key = ? AND episode > 0', id
      )
      follow(db, { ...f, known: [...new Set([...f.known, ...was?.known ?? [], ...have.map(keyOf)])] })
    }
  }
  if (left) return
  for (const table of ['favorites', 'guide_group_items', 'out_ids']) {
    db.run(`DELETE FROM ${table} WHERE item_id = ?`, old)
  }
  for (const table of ['art', 'followed', 'series']) db.run(`DELETE FROM ${table} WHERE id = ?`, old)
}

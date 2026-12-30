// Per-user state: preferences, favourites, hidden channels, resume positions, watch history.

import type { ItemKind, Progress, Play, Recording } from '@broadcastr/core/types'
import {
  DEFAULT_PREFS, LIST_PREFS, cleanPrefs, withChange, type ContinueItem, type ListChanges, type UserPrefs,
} from '@broadcastr/core/prefs'
import { inOrder, isFinished } from '@broadcastr/core/lib/episodes'
import { isRecordingSeen } from '@broadcastr/core/lib/recordings'
import type { App } from '../app'
import { fitFor } from './parental'
import type { Queries } from './queries'
import type { Viewer } from './viewer'

export class UserData {
  constructor (private app: App, private queries: Queries) {}
  private get db () { return this.app.db }

  /** Changes only this user's clients need to hear about */
  changed (userId: string, tables: string[]) {
    for (const t of tables) { this.app.versions[`${t}:${userId}`] = (this.app.versions[`${t}:${userId}`] || 0) + 1 }
    this.app.events.send({ type: 'changed', tables }, userId)
  }

  // ---------------------------------------------------------------- prefs

  /** What each profile has stored, as it was read last: nearly every request asks for it */
  private read = new Map<string, { raw: string, saved: Partial<UserPrefs> }>()
  private saved (userId: string): Partial<UserPrefs> {
    const raw = this.db.get<{ prefs: string | null }>('SELECT prefs FROM users WHERE id = ?', userId)?.prefs
    if (!raw) return {}
    const had = this.read.get(userId)
    if (had?.raw === raw) return had.saved
    let saved: Partial<UserPrefs> = {}
    // (looked through here too, so that a profile with something in it that can't be is itself again)
    try { saved = cleanPrefs(JSON.parse(raw)) } catch { /* unreadable: as if nothing had been chosen */ }
    this.read.set(userId, { raw, saved })
    return saved
  }

  prefs (userId: string): UserPrefs {
    const p = { ...DEFAULT_PREFS, ...this.saved(userId) }
    // Leagues added to the defaults later get switched on once
    const fresh = DEFAULT_PREFS.sportsLeagues.filter((l) => !p.sportsLeaguesSeen.includes(l))
    if (fresh.length) {
      p.sportsLeagues = [...new Set([...p.sportsLeagues, ...fresh])]
      p.sportsLeaguesSeen = [...DEFAULT_PREFS.sportsLeagues]
    }
    // How channels and titles are listed is the server's (the IPTV Manager), the same for everybody
    const s = this.app.settings
    return { ...p, combineVariants: s.combineVariants, qualityPref: s.qualityPref, hideNoGuide: s.hideNoGuide,
      showHidden: false }
  }

  /** `lists`: what was put in a setting that is a list, and taken out of it (core/src/prefs.ts) */
  setPrefs (userId: string, patch: Partial<UserPrefs> & { lists?: ListChanges }) {
    const cur = this.prefs(userId)
    const lists: Partial<UserPrefs> = {}
    if (patch?.lists) for (const k of LIST_PREFS) if (patch.lists[k]) lists[k] = withChange(cur[k], patch.lists[k])
    const next: UserPrefs = { ...cur, ...cleanPrefs(patch), ...cleanPrefs(lists) }
    // (its other devices hear of it, and only of something that is another now)
    if (JSON.stringify(next) !== JSON.stringify(cur)) {
      this.db.run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(next), userId)
      this.changed(userId, ['prefs'])
    }
    return next
  }

  viewer (u: { id: string, kids?: boolean, maxRating?: number, allowUnrated?: boolean }): Viewer {
    return {
      id: u.id,
      prefs: this.prefs(u.id),
      kids: u.kids,
      maxRating: u.kids ? u.maxRating : undefined,
      allowUnrated: u.kids ? !!u.allowUnrated : true,
    }
  }

  // ---------------------------------------------------------------- favourites

  favorites (userId: string) {
    return this.db.all<{ item_id: string, kind: ItemKind, added: number }>(
      'SELECT item_id, kind, added FROM favorites WHERE user_id = ?',
      userId
    )
      .map((r) => ({ itemId: r.item_id, kind: r.kind, added: r.added }))
  }

  toggleFavorite (userId: string, itemId: string, kind: ItemKind): boolean {
    const exists = this.db.get('SELECT 1 FROM favorites WHERE user_id = ? AND item_id = ?', userId, itemId)
    if (exists) this.db.run('DELETE FROM favorites WHERE user_id = ? AND item_id = ?', userId, itemId)
    else {
      this.db.run(
        'INSERT INTO favorites (user_id, item_id, kind, added) VALUES (?, ?, ?, ?)',
        userId, itemId, kind, Date.now()
      )
    }
    this.changed(userId, ['favorites', kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series'])
    return !exists
  }

  // ---------------------------------------------------------------- the order of Favourites

  /** One place up or down in Favourites, given as they are listed now */
  moveInOrder (userId: string, ids: string[], id: string, dir: -1 | 1) {
    const i = ids.indexOf(id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    const next = [...ids]
    ;[next[i], next[j]] = [next[j], next[i]]
    this.setFavOrder(userId, next)
  }

  /** The order somebody put their Favourites in (every other list is the server's: data/lineup.ts) */
  setFavOrder (userId: string, ids: string[]) {
    this.db.tx(() => {
      this.db.run("DELETE FROM list_order WHERE user_id = ? AND list = 'fav'", userId)
      ids.forEach((id, k) => this.db.run(
        "INSERT OR REPLACE INTO list_order (user_id, list, item_id, sort) VALUES (?, 'fav', ?, ?)", userId, id, k
      ))
    })
    this.changed(userId, ['favorites', 'channels'])
  }

  // ---------------------------------------------------------------- resume positions

  progress (userId: string, itemId: string): Progress | undefined {
    const r = this.db.get<any>('SELECT * FROM progress WHERE user_id = ? AND item_id = ?', userId, itemId)
    return r ? rowToProgress(r) : undefined
  }

  private recording (id: string) { return this.db.docs<Recording>('recordings').get(id) }

  /**
   * How far somebody has got with a recording. It is as long as it is by now: what was watched while it was being
   * made was kept with the length it had then.
   */
  recordingProgress (userId: string, rec: Recording): Progress | undefined {
    const p = this.progress(userId, rec.id)
    const long = rec.duration ?? (rec.status === 'recording' ? (Date.now() - rec.started) / 1000 : 0)
    return p && { ...p, duration: long || p.duration }
  }

  progressFor (userId: string, ids: string[]): Record<string, Progress> {
    const out: Record<string, Progress> = {}
    for (const id of ids) { const p = this.progress(userId, id); if (p) out[id] = p }
    return out
  }

  saveProgress (userId: string, p: Progress, at = Date.now()) {
    // (deleted while it played: the player tells of its last place after that)
    if (p.kind === 'recording' && !this.recording(p.itemId)) return
    this.db.run('INSERT OR REPLACE INTO progress (user_id, item_id, kind, position, duration, updated, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
      userId, p.itemId, p.kind, p.position, p.duration, at, p.title ?? null)
  }

  progressChanged (userId: string) { this.changed(userId, ['progress']) }

  /**
   * Said by hand: these were seen to the end, or not at all. For what was watched somewhere else, and for what only
   * looks watched because somebody skipped to its end.
   */
  mark (userId: string, kind: Progress['kind'], ids: string[], watched: boolean) {
    this.db.tx(() => {
      if (!watched) {
        for (const id of ids) this.db.run('DELETE FROM progress WHERE user_id = ? AND item_id = ?', userId, id)
        return
      }
      const items = kind === 'movie' ? ids.map((id) => this.queries.movie(id)).filter((m) => !!m)
        : kind === 'recording' ? ids.map((id) => this.recording(id)).filter((r) => !!r)
        : ids.map((id) => this.queries.episode(id)).filter((e) => !!e).sort(inOrder)
      // A moment after each other, in the order they were shown: what comes next goes by the one seen last
      const from = Date.now() - items.length + 1
      for (const [i, item] of items.entries()) {
        const { id } = item
        // (as long as it is, where that is known: what shows how far somebody got then shows all of it)
        const length = Math.max(1, Math.round(item.duration ?? 0))
        const title = kind === 'movie' ? (item as { name: string }).name : (item as { title: string }).title
        this.saveProgress(userId, { itemId: id, kind, position: length, duration: length, updated: 0, title }, from + i)
      }
    })
    this.changed(userId, ['progress'])
  }

  continueItems (
    userId: string, kinds: Progress['kind'][] = ['movie', 'episode', 'recording'], limit = 24
  ): ContinueItem[] {
    // Of a show the episode last seen (its id is the show's, and something after the last colon): a long show marked as
    // seen is one row then, and not all there is room for
    const rows = this.db.all<any>(
      `SELECT *, MAX(updated) FROM progress WHERE user_id = ?
       GROUP BY CASE kind WHEN 'episode' THEN rtrim(item_id, replace(item_id, ':', '')) ELSE item_id END
       ORDER BY updated DESC LIMIT 2000`, userId
    )
    const out: ContinueItem[] = []
    const seenSeries = new Set<string>()
    const enabled = new Set(this.queries.catalog.enabledIds())
    // (a profile made one for kids, or given a lower limit, may have begun what it no longer sees)
    const user = this.app.auth.user(userId)
    const who = user && this.viewer(user)
    const may = (x: { id: string, group?: string }) => !who || this.queries.kidsOk(who, x)
    for (const r of rows) {
      if (out.length >= limit) break
      const p = rowToProgress(r)
      if (p.kind === 'recording') {
        const recording = kinds.includes('recording') && !p.hidden ? this.recording(p.itemId) : undefined
        const progress = recording && this.recordingProgress(userId, recording)
        if (!progress || isRecordingSeen(recording, progress)) continue
        // (as in the list of them: by where its channel is now, else by where it was)
        if (user && !fitFor(user, this.queries.channel(recording.channelId) ?? recording)) continue
        out.push({ kind: 'recording', recording, progress, updated: p.updated })
      } else if (p.kind === 'movie' && kinds.includes('movie')) {
        if (p.hidden || isFinished(p)) continue
        const movie = this.queries.movie(p.itemId)
        if (!movie || !enabled.has(movie.sourceId) || !may(movie)) continue
        out.push({ kind: 'movie', movie: this.queries.copies.named('movie', movie), progress: p, updated: p.updated })
      } else if (p.kind === 'episode' && kinds.includes('episode')) {
        const sid = p.itemId.slice(0, p.itemId.lastIndexOf(':'))
        if (seenSeries.has(sid)) continue
        seenSeries.add(sid)
        if (p.hidden) continue
        const found = this.queries.series(sid)
        if (!found || !enabled.has(found.sourceId) || !may(found)) continue
        const series = this.queries.copies.named('series', found)
        const eps = this.queries.episodes(sid).sort(inOrder)
        const i = eps.findIndex((e) => e.id === p.itemId)
        if (i < 0) continue
        if (!isFinished(p)) {
          out.push({ kind: 'episode', series, episode: eps[i], progress: p, next: false, updated: p.updated })
        } else if (eps[i + 1]) {
          out.push({ kind: 'episode', series, episode: eps[i + 1], next: true, updated: p.updated })
        }
      }
    }
    return out
  }

  hideContinue (userId: string, kind: Progress['kind'], id: string) {
    if (kind !== 'episode') this.db.run('UPDATE progress SET hidden = 1 WHERE user_id = ? AND item_id = ?', userId, id)
    else {
      const latest = this.db.get<{ item_id: string }>(
        "SELECT item_id FROM progress WHERE user_id = ? AND item_id LIKE ? ORDER BY updated DESC LIMIT 1",
        userId, id + ':%'
      )
      if (latest) {
        this.db.run('UPDATE progress SET hidden = 1 WHERE user_id = ? AND item_id = ?', userId, latest.item_id)
      }
    }
    this.changed(userId, ['progress'])
  }

  // ---------------------------------------------------------------- watch history

  savePlay (userId: string, p: Play, final: boolean, device?: string) {
    // A play belongs to whoever started it: an id can't be taken over by another profile
    this.db.run(`INSERT INTO plays (id, user_id, kind, item_id, group_id, title, sub, image, started, updated, seconds, client, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET seconds = excluded.seconds, updated = excluded.updated, sub = excluded.sub WHERE plays.user_id = excluded.user_id`,
    p.id, userId, p.kind, p.itemId, p.groupId, p.title, p.sub
      ?? null, p.image
        ?? null, p.started, p.updated, Math.round(p.seconds), p.client
          ? String(p.client).slice(0, 40)
          : null, device ?? null)
    if (final) this.changed(userId, ['plays'])
  }

  plays (userId: string): Play[] {
    return this.db.all<any>('SELECT * FROM plays WHERE user_id = ? ORDER BY started', userId).map(rowToPlay)
  }

  /** Everyone's history, with who watched (admins) */
  allPlays (): Play[] {
    return this.db.all<any>(
      'SELECT p.*, u.name AS user_name, u.color AS user_color FROM plays p JOIN users u ON u.id = p.user_id ORDER BY p.started'
    ).map((r) => ({ ...rowToPlay(r), userId: r.user_id, userName: r.user_name, userColor: r.user_color ?? undefined }))
  }

  /** Something an outside app (IPTV app, HDHomeRun client) streamed: kept in that profile's history */
  appPlay (userId: string, p: Omit<Play, 'id' | 'updated' | 'seconds'> & { device?: string }, seconds: number) {
    if (seconds < 30) return
    this.savePlay(
      userId,
      {
        ...p,
        id: 'app-' + p.started.toString(36) + Math.random().toString(36).slice(2, 6),
        updated: Date.now(),
        seconds,
      },
      true,
      p.device
    )
  }

  clearHistory (userId: string) {
    this.db.run('DELETE FROM plays WHERE user_id = ?', userId)
    this.changed(userId, ['plays', 'channels'])
  }

  /** Everything that is this profile's own (its backup file): the lineup is the server's, and in the server's */
  exportUser (userId: string) {
    return {
      prefs: this.prefs(userId),
      favorites: this.favorites(userId),
      favOrder: this.db.all<{ item_id: string }>(
        "SELECT item_id FROM list_order WHERE user_id = ? AND list = 'fav' ORDER BY sort", userId
      ).map((r) => r.item_id),
      progress: this.db.all(
        'SELECT item_id, kind, position, duration, updated, title, hidden FROM progress WHERE user_id = ?',
        userId
      ),
    }
  }

  importUser (userId: string, data: {
    prefs?: Partial<UserPrefs>
    favorites?: { itemId: string, kind: ItemKind, added: number }[]
    progress?: any[]
    favOrder?: unknown
  }) {
    this.db.tx(() => {
      if (data.prefs) this.setPrefs(userId, data.prefs)
      for (const f of data.favorites ?? []) {
        this.db.run(
          'INSERT OR REPLACE INTO favorites (user_id, item_id, kind, added) VALUES (?, ?, ?, ?)',
          userId, f.itemId, f.kind, f.added || Date.now()
        )
      }
      for (const p of data.progress ?? []) {
        this.db.run('INSERT OR REPLACE INTO progress (user_id, item_id, kind, position, duration, updated, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          userId, p.item_id
            ?? p.itemId, p.kind, p.position, p.duration, p.updated ?? Date.now(), p.title ?? null, p.hidden ? 1 : null)
      }
    })
    if (Array.isArray(data.favOrder)) {
      this.setFavOrder(userId, data.favOrder.filter((x): x is string => typeof x === 'string').slice(0, 5000))
    }
    this.changed(userId, ['favorites', 'progress', 'channels', 'movies', 'series'])
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rowToProgress = (r: any): Progress => ({
  itemId: r.item_id,
  kind: r.kind,
  position: r.position,
  duration: r.duration,
  updated: r.updated,
  title: r.title ?? undefined,
  hidden: !!r.hidden || undefined,
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToPlay (r: any): Play {
  return {
    id: r.id,
    kind: r.kind,
    itemId: r.item_id,
    groupId: r.group_id,
    title: r.title,
    sub: r.sub ?? undefined,
    image: r.image ?? undefined,
    started: r.started,
    updated: r.updated,
    seconds: r.seconds,
    client: r.client ?? undefined,
  }
}

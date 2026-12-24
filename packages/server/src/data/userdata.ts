// Per-user state: preferences, favourites, hidden channels, resume positions, watch history.

import type { ItemKind, Progress, Play } from '@broadcastr/core/types'
import { DEFAULT_PREFS, type UserPrefs, type ContinueItem } from '@broadcastr/core/prefs'
import { inOrder, isFinished } from '@broadcastr/core/lib/episodes'
import type { App } from '../app'
import type { Queries, Viewer } from './queries'

export class UserData {
  constructor (private app: App, private queries: Queries) {}
  private get db () { return this.app.db }

  /** Changes only this user's clients need to hear about */
  changed (userId: string, tables: string[]) {
    for (const t of tables) { this.app.versions[`${t}:${userId}`] = (this.app.versions[`${t}:${userId}`] || 0) + 1 }
    this.app.events.send({ type: 'changed', tables }, userId)
  }

  // ---------------------------------------------------------------- prefs

  prefs (userId: string): UserPrefs {
    const r = this.db.get<{ prefs: string | null }>('SELECT prefs FROM users WHERE id = ?', userId)
    const saved = r?.prefs ? JSON.parse(r.prefs) as Partial<UserPrefs> : {}
    const p = { ...DEFAULT_PREFS, ...saved }
    // Leagues added to the defaults later get switched on once
    const fresh = DEFAULT_PREFS.sportsLeagues.filter((l) => !p.sportsLeaguesSeen.includes(l))
    if (fresh.length) {
      p.sportsLeagues = [...new Set([...p.sportsLeagues, ...fresh])]
      p.sportsLeaguesSeen = [...DEFAULT_PREFS.sportsLeagues]
    }
    return p
  }

  setPrefs (userId: string, patch: Partial<UserPrefs>) {
    const cur = this.prefs(userId)
    const next: UserPrefs = { ...cur }
    for (const k of Object.keys(DEFAULT_PREFS) as (keyof UserPrefs)[]) {
      if (k in patch && patch[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = patch[k]
    }
    this.db.run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(next), userId)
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

  // ---------------------------------------------------------------- channel prefs

  /** What somebody chose for one channel: only what is given changes, and a row with nothing left in it goes */
  private writePref (userId: string, channelId: string, patch: { hidden?: boolean, order?: number, first?: boolean }) {
    const cur = this.db.get<{ hidden: number | null, sort: number | null, first: number | null }>(
      'SELECT hidden, sort, first FROM chan_prefs WHERE user_id = ? AND channel_id = ?',
      userId, channelId
    )
    const hidden = 'hidden' in patch ? (patch.hidden ? 1 : null) : cur?.hidden ?? null
    const sort = 'order' in patch ? (patch.order ?? null) : cur?.sort ?? null
    const first = 'first' in patch ? (patch.first ? 1 : null) : cur?.first ?? null
    if (!hidden && sort === null && !first) {
      this.db.run('DELETE FROM chan_prefs WHERE user_id = ? AND channel_id = ?', userId, channelId)
    } else {
      this.db.run(
        'INSERT OR REPLACE INTO chan_prefs (user_id, channel_id, hidden, sort, first) VALUES (?, ?, ?, ?, ?)',
        userId, channelId, hidden, sort, first
      )
    }
  }

  setChannelPref (userId: string, channelId: string, patch: { hidden?: boolean, order?: number }) {
    const given = {
      ...('hidden' in patch ? { hidden: !!patch.hidden } : {}),
      ...('order' in patch ? { order: typeof patch.order === 'number' ? patch.order : undefined } : {}),
    }
    if (Object.keys(given).length) this.writePref(userId, channelId, given)
    this.changed(userId, ['chanPrefs', 'channels'])
  }

  /**
   * A channel, given as all its versions (HD, FHD …): hidden or shown together, as they are one row wherever
   * they are listed, and which of them plays first (null: the one the settings would pick).
   */
  setChannels (userId: string, ids: string[], patch: { hidden?: boolean, first?: string | null }) {
    this.db.tx(() => {
      for (const id of ids) {
        this.writePref(userId, id, {
          ...('hidden' in patch ? { hidden: !!patch.hidden } : {}),
          ...('first' in patch ? { first: id === patch.first } : {}),
        })
      }
    })
    this.changed(userId, ['chanPrefs', 'channels'])
  }

  /** One place up or down in Favourites, given as they are listed now */
  moveInOrder (userId: string, ids: string[], id: string, dir: -1 | 1) {
    const i = ids.indexOf(id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    const next = [...ids]
    ;[next[i], next[j]] = [next[j], next[i]]
    this.setOrder(userId, 'fav', next)
  }

  /**
   * The order somebody put a list in: the channels of a group (the list is its key, 'fav' for Favourites), or the
   * groups themselves ('groups:live', 'groups:movie', 'groups:series'). None: the provider's order again.
   */
  setOrder (userId: string, list: string, ids: string[]) {
    this.db.tx(() => {
      this.db.run('DELETE FROM list_order WHERE user_id = ? AND list = ?', userId, list)
      ids.forEach((id, k) => this.db.run(
        'INSERT OR REPLACE INTO list_order (user_id, list, item_id, sort) VALUES (?, ?, ?, ?)', userId, list, id, k
      ))
    })
    this.changed(userId, list.startsWith('groups:') ? ['groups'] : ['chanPrefs', 'channels'])
  }

  /** Which lists somebody put in an order of their own */
  ordered (userId: string): string[] {
    return this.db.all<{ list: string }>('SELECT DISTINCT list FROM list_order WHERE user_id = ?', userId)
      .map((r) => r.list)
  }

  resetChannelPrefs (userId: string, what: 'hidden' | 'order' | 'version' | 'all') {
    if (what === 'hidden') this.db.run('UPDATE chan_prefs SET hidden = NULL WHERE user_id = ?', userId)
    else if (what === 'order') {
      this.db.run('UPDATE chan_prefs SET sort = NULL WHERE user_id = ?', userId)
      this.db.run("DELETE FROM list_order WHERE user_id = ? AND list NOT LIKE 'groups:%'", userId)
    }
    else if (what === 'version') this.db.run('UPDATE chan_prefs SET first = NULL WHERE user_id = ?', userId)
    else this.db.run('DELETE FROM chan_prefs WHERE user_id = ?', userId)
    this.db.run(
      'DELETE FROM chan_prefs WHERE user_id = ? AND hidden IS NULL AND sort IS NULL AND first IS NULL', userId
    )
    this.changed(userId, ['chanPrefs', 'channels'])
  }

  // ---------------------------------------------------------------- resume positions

  progress (userId: string, itemId: string): Progress | undefined {
    const r = this.db.get<any>('SELECT * FROM progress WHERE user_id = ? AND item_id = ?', userId, itemId)
    return r
      ? {
        itemId: r.item_id,
        kind: r.kind,
        position: r.position,
        duration: r.duration,
        updated: r.updated,
        title: r.title ?? undefined,
        hidden: !!r.hidden || undefined,
      }
      : undefined
  }

  progressFor (userId: string, ids: string[]): Record<string, Progress> {
    const out: Record<string, Progress> = {}
    for (const id of ids) { const p = this.progress(userId, id); if (p) out[id] = p }
    return out
  }

  saveProgress (userId: string, p: Progress) {
    this.db.run('INSERT OR REPLACE INTO progress (user_id, item_id, kind, position, duration, updated, title, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
      userId, p.itemId, p.kind, p.position, p.duration, Date.now(), p.title ?? null)
  }

  progressChanged (userId: string) { this.changed(userId, ['progress']) }

  /**
   * Said by hand: these were seen to the end, or not at all. For what was watched somewhere else, and for what only
   * looks watched because somebody skipped to its end.
   */
  mark (userId: string, kind: 'movie' | 'episode', ids: string[], watched: boolean) {
    this.db.tx(() => {
      for (const id of ids) {
        if (!watched) {
          this.db.run('DELETE FROM progress WHERE user_id = ? AND item_id = ?', userId, id)
          continue
        }
        const item = kind === 'movie' ? this.queries.movie(id) : this.queries.episode(id)
        if (!item) continue
        // (as long as it is, where that is known: what shows how far somebody got then shows all of it)
        const length = Math.max(1, Math.round(item.duration ?? 0))
        const title = kind === 'movie' ? (item as { name: string }).name : (item as { title: string }).title
        this.saveProgress(userId, { itemId: id, kind, position: length, duration: length, updated: 0, title })
      }
    })
    this.changed(userId, ['progress'])
  }

  continueItems (userId: string, kinds: ('movie' | 'episode')[] = ['movie', 'episode'], limit = 24): ContinueItem[] {
    const rows = this.db.all<any>('SELECT * FROM progress WHERE user_id = ? ORDER BY updated DESC LIMIT 400', userId)
    const out: ContinueItem[] = []
    const seenSeries = new Set<string>()
    const enabled = new Set(this.queries.catalog.enabledIds())
    for (const r of rows) {
      if (out.length >= limit) break
      const p: Progress = {
        itemId: r.item_id,
        kind: r.kind,
        position: r.position,
        duration: r.duration,
        updated: r.updated,
        title: r.title ?? undefined,
        hidden: !!r.hidden || undefined,
      }
      if (p.kind === 'movie' && kinds.includes('movie')) {
        if (p.hidden || isFinished(p)) continue
        const movie = this.queries.movie(p.itemId)
        if (movie && enabled.has(movie.sourceId)) out.push({ kind: 'movie', movie, progress: p, updated: p.updated })
      } else if (p.kind === 'episode' && kinds.includes('episode')) {
        const sid = p.itemId.slice(0, p.itemId.lastIndexOf(':'))
        if (seenSeries.has(sid)) continue
        seenSeries.add(sid)
        if (p.hidden) continue
        const series = this.queries.series(sid)
        if (!series || !enabled.has(series.sourceId)) continue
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

  hideContinue (userId: string, kind: 'movie' | 'episode', id: string) {
    if (kind === 'movie') this.db.run('UPDATE progress SET hidden = 1 WHERE user_id = ? AND item_id = ?', userId, id)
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

  /** Everything this user has (backup) */
  exportUser (userId: string) {
    return {
      prefs: this.prefs(userId),
      favorites: this.favorites(userId),
      chanPrefs: this.queries.chanPrefs(userId),
      order: this.db.all<{ list: string, item_id: string }>(
        'SELECT list, item_id FROM list_order WHERE user_id = ? ORDER BY list, sort', userId
      ).map((r) => [r.list, r.item_id]),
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
    chanPrefs?: { id: string, hidden?: boolean, order?: number, first?: boolean }[]
    order?: unknown
  }) {
    // (lists somebody put in an order of their own: each as it was, in place of the one here)
    const lists = new Map<string, string[]>()
    for (const pair of Array.isArray(data.order) ? data.order.slice(0, 50_000) : []) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') continue
      lists.set(pair[0], [...(lists.get(pair[0]) ?? []), pair[1]])
    }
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
      for (const c of data.chanPrefs ?? []) {
        if (c.hidden || c.first || c.order !== undefined) {
          this.db.run(
            'INSERT OR REPLACE INTO chan_prefs (user_id, channel_id, hidden, sort, first) VALUES (?, ?, ?, ?, ?)',
            userId,
            c.id,
            c.hidden ? 1 : null,
            c.order ?? null,
            c.first ? 1 : null
          )
        }
      }
    })
    for (const [list, ids] of lists) this.setOrder(userId, list, ids)
    this.changed(userId, ['favorites', 'progress', 'chanPrefs', 'channels', 'movies', 'series', 'groups'])
  }
}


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

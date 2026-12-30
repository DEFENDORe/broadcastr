// New episodes of the series people have as a favourite. A show's episodes are compared with the ones
// it had before: after every import, after a library scan, and when somebody opens its page. Most
// providers only give a show's episodes when asked for that one show, so those are asked for here, a
// couple a second, and only if the provider says the show has changed (or says nothing about it).
// What is new stays new for a person until they have opened the show's page or begun the episode.

import type { Episode, Series } from '@broadcastr/core/types'
import { episodeLabel, numbersIn } from '@broadcastr/core/lib/episodeNumbers'
import { HOUR } from '@broadcastr/core/lib/util'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Queries } from './queries'
import type { UserData } from './userdata'
import { loadXtreamEpisodes } from '../import/xtream'
import { Pace } from '../net/pace'

/** What is known about a show somebody follows (kept in the `followed` table) */
interface Followed {
  id: string
  /** Every episode it has had, as "season x episode": providers give them new ids now and then */
  known: string[]
  news: (NewEpisode & { found: number })[]
  /** When the provider says it last changed, as it was when its episodes were last asked for */
  modified?: number
  looked: number
}
/** `last`: of several in one file, the last one's number */
type NewEpisode = { season: number, episode: number, last?: number }

/** Shows are looked at this long after something changed, as changes come in bursts (overridable for tests) */
const SOON = Number(process.env.BROADCASTR_EPISODES_SECONDS || 10) * 1000
/** A provider that doesn't say when a show changed is asked at most this often */
const ASK_AGAIN = 12 * HOUR
/** This many at once is a provider that has numbered its episodes afresh, not news */
const TOO_MANY = 40
/** The latest few are kept */
const KEPT = 60
const PER_SECOND = 2

const keyOf = (e: NewEpisode) => `${e.season}x${e.episode}`
/** All that is in its file, as they are known by */
const keysOf = (e: NewEpisode) => numbersIn(e).map((episode) => keyOf({ season: e.season, episode }))
const plainly = ({ season, episode, last }: NewEpisode): NewEpisode => ({ season, episode, ...(last ? { last } : {}) })
const inOrder = (a: NewEpisode, b: NewEpisode) => a.season - b.season || a.episode - b.episode

export class NewEpisodes {
  private timer?: ReturnType<typeof setTimeout>
  private pace = new Pace(PER_SECOND)
  private busy = false
  private closed = false

  constructor (private app: App, private queries: Queries, private userdata: UserData) { this.soon(60_000) }
  private get db () { return this.app.db }

  /** Something changed: looks at the shows people follow in a moment */
  soon (ms = SOON) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.look().catch((e) => this.app.log('warn', 'new episodes: ' + (e as Error).message))
    }, ms)
    this.timer.unref?.()
  }

  private followers () {
    const out = new Map<string, string[]>()
    for (const r of this.db.all<{ item_id: string, user_id: string }>(
      "SELECT item_id, user_id FROM favorites WHERE kind = 'series'"
    )) {
      const l = out.get(r.item_id)
      if (l) l.push(r.user_id); else out.set(r.item_id, [r.user_id])
    }
    return out
  }

  private get (id: string) { return this.db.docs<Followed>('followed').get(id) }
  private save (f: Followed) {
    this.db.run('INSERT OR REPLACE INTO followed (id, data) VALUES (?, ?)', f.id, JSON.stringify(f))
  }

  private async look () {
    if (this.closed) return
    if (this.busy) { this.soon(); return }
    this.busy = true
    try {
      const followed = this.followers()
      for (const { id } of this.db.all<{ id: string }>('SELECT id FROM followed')) {
        if (!followed.has(id)) this.db.run('DELETE FROM followed WHERE id = ?', id)
      }
      for (const id of followed.keys()) {
        const series = this.queries.series(id)
        if (!series || !await this.refresh(series)) continue
        if (this.closed) return
        this.note(id)
        const f = this.get(id)
        if (f) this.save({ ...f, modified: series.added, looked: Date.now() })
      }
    } finally { this.busy = false }
  }

  /** Makes sure the episodes in the database are the ones the provider has now. False: it couldn't. */
  private async refresh (series: Series): Promise<boolean> {
    const src = this.app.source(series.sourceId)
    // (a playlist, a folder or a media server has brought its episodes along already)
    if (src?.type !== 'xtream') return true
    if (!src.enabled || series.seriesId === undefined) return false
    const f = this.get(series.id)
    if (f && (series.added ? f.modified === series.added : Date.now() - f.looked < ASK_AGAIN)) return false
    await this.pace.turn()
    if (this.closed) return false
    try {
      if (await loadXtreamEpisodes(this.db, src, series)) this.app.changed(['episodes'])
    } catch { return false }
    return true
  }

  /** Compares a show's episodes with what it had. `by`: who has its page open, and needs no telling. */
  note (id: string, by?: string) {
    const followers = this.followers().get(id)
    const series = this.queries.series(id)
    if (!followers || !series) return
    const episodes = this.queries.episodes(id).filter((e) => e.episode > 0)
    if (!episodes.length) return
    const was = this.get(id)
    const known = new Set(was?.known)
    const fresh = new Map<string, Episode>()
    // (what is in a file with an episode it had is no news: that it holds two may only be known since today)
    for (const e of episodes) if (!keysOf(e).some((k) => known.has(k))) fresh.set(keyOf(e), e)
    const all = [...new Set([...known, ...episodes.flatMap(keysOf)])]
    if (was && all.length === known.size) return
    const found = Date.now()
    // (the first time there is nothing to compare with: these are simply the ones it has)
    // (specials were counted among the first season once: that they are told apart now is no news either)
    const news = was && fresh.size <= TOO_MANY
      ? [...fresh.values()].filter((e) => e.season || !known.has(keyOf({ ...e, season: 1 }))).sort(inOrder)
      : []
    this.save({
      id,
      known: all,
      news: [...was?.news ?? [], ...news.map((e) => ({ ...plainly(e), found }))].slice(-KEPT),
      modified: was?.modified,
      looked: was?.looked ?? 0,
    })
    if (!news.length) return
    this.app.log('info', `${series.name}: ${news.length} new episode${news.length > 1 ? 's' : ''}`)
    for (const userId of followers) {
      this.userdata.changed(userId, ['favorites'])
      if (userId !== by) this.tell(userId, series, news)
    }
  }

  private tell (userId: string, series: Series, news: Episode[]) {
    const user = this.app.auth.users().find((u) => u.id === userId)
    const { parental } = this.queries
    // Its name goes through a public service: not if it is kept from somebody here
    if (
      !user
      || (parental.pinSet && parental.vodLocked('series', series))
      || !this.queries.kidsOk(this.userdata.viewer(user), series)
    ) {
      return
    }
    const last = news[news.length - 1]
    const title = /^(episode|ep\.?)\s*\d+$/i.test(last.title) ? '' : ` · ${last.title}`
    const text = news.length === 1
      ? `New episode: ${episodeLabel(last)}${title}`
      : `${news.length} new episodes, up to ${episodeLabel(last)}`
    this.app.phone?.tell({ kind: 'episode', title: displayTitle(series.name), text }, userId)
  }

  /** What is new to this person, by show */
  newFor (userId: string): Map<string, NewEpisode[]> {
    const out = new Map<string, NewEpisode[]>()
    const rows = this.db.all<{ id: string, data: string, since: number }>(
      `SELECT f.item_id AS id, w.data AS data, MAX(f.added, COALESCE(f.seen, 0)) AS since
       FROM favorites f JOIN followed w ON w.id = f.item_id WHERE f.user_id = ? AND f.kind = 'series'`, userId)
    for (const r of rows) {
      const news = (JSON.parse(r.data) as Followed).news.filter((e) => e.found > r.since)
      if (!news.length) continue
      const begun = new Set(this.db.all<{ season: number, episode: number }>(
        'SELECT e.season, e.episode FROM episodes e JOIN progress p ON p.item_id = e.id AND p.user_id = ? WHERE e.series_key = ?',
        userId, r.id).map(keyOf))
      const left = news.filter((e) => !begun.has(keyOf(e))).sort(inOrder)
      if (left.length) out.set(r.id, left.map(plainly))
    }
    return out
  }

  /** Somebody opened a show's page (any of its copies): what was new to them, which it no longer is */
  seen (userId: string, ids: string[]): NewEpisode[] {
    const news = this.newFor(userId)
    const here = ids.filter((id) => news.has(id))
    for (const id of here) {
      this.db.run('UPDATE favorites SET seen = ? WHERE user_id = ? AND item_id = ?', Date.now(), userId, id)
    }
    if (here.length) this.userdata.changed(userId, ['favorites'])
    return here.flatMap((id) => news.get(id)!)
  }

  close () { this.closed = true; clearTimeout(this.timer) }
}

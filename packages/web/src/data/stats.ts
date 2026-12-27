// Watch history & analytics. Each viewing is a "play" row with the seconds actually watched
// (paused / buffering time doesn't count). Kept per profile on the server.

import { episodeLabel } from '@broadcastr/core/lib/episodeNumbers'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { Channel, Movie, Series, Episode, Play } from '@broadcastr/core/types'
import { backend } from '../backend'
import { get } from '../backend/http'

export type PlayKind = Play['kind']

/** A viewing counts as a "play" once this much has been watched (so channel surfing isn't counted). */
const COUNT_AFTER = 30

export interface PlayTarget {
  kind: PlayKind
  itemId: string
  groupId: string
  title: string
  sub?: string
  image?: string
}

export function targetOf (item:
  | { kind: 'live', channel: Channel }
  | { kind: 'catchup', channel: Channel, programme: { title: string } }
  | { kind: 'movie', movie: Movie }
  | { kind: 'episode', episode: Episode, series: Series }
  | { kind: 'recording', recording: { id: string, title: string } }): PlayTarget {
  switch (item.kind) {
    case 'live':
      return {
        kind: 'live',
        itemId: item.channel.id,
        groupId: item.channel.id,
        title: item.channel.name,
        image: item.channel.logo,
      }
    case 'catchup':
      return {
        kind: 'catchup',
        itemId: item.channel.id,
        groupId: item.channel.id,
        title: item.channel.name,
        sub: item.programme.title,
        image: item.channel.logo,
      }
    case 'movie':
      return {
        kind: 'movie',
        itemId: item.movie.id,
        groupId: item.movie.id,
        title: displayTitle(item.movie.name),
        image: item.movie.poster,
      }
    case 'episode':
      return {
        kind: 'episode',
        itemId: item.episode.id,
        groupId: item.series.id,
        title: displayTitle(item.series.name),
        sub: `${episodeLabel(item.episode)} · ${item.episode.title}`,
        image: item.series.poster,
      }
    case 'recording':
      return { kind: 'recording', itemId: item.recording.id, groupId: item.recording.id, title: item.recording.title }
  }
}

/** Tracks the current viewing; the player calls `tick` while video is actually playing. */
export class WatchTracker {
  private cur: Play | null = null
  private lastTick = 0
  private dirty = false
  private lastFlush = 0

  begin (t: PlayTarget) {
    this.end()
    const now = Date.now()
    this.cur = {
      id: now.toString(36) + Math.random().toString(36).slice(2, 7),
      ...t,
      started: now,
      updated: now,
      seconds: 0,
    }
    this.lastTick = 0
  }

  /** Call often (e.g. every 500 ms) with whether the video is really playing. */
  tick (playing: boolean, programmeTitle?: string) {
    const c = this.cur
    if (!c) return
    const now = performance.now()
    if (playing && this.lastTick) {
      const dt = (now - this.lastTick) / 1000
      if (dt > 0 && dt < 5) {
        c.seconds += dt
        c.updated = Date.now()
        this.dirty = true
      }
    }
    this.lastTick = playing ? now : 0
    if (programmeTitle && c.kind === 'live') c.sub = programmeTitle
    if (this.dirty && now - this.lastFlush > 15_000 && c.seconds >= COUNT_AFTER) this.flush()
  }

  end () {
    if (this.cur && this.cur.seconds >= COUNT_AFTER) this.flush(true)
    this.cur = null
    this.lastTick = 0
  }

  private flush (final = false) {
    const c = this.cur
    if (!c) return
    this.dirty = false
    this.lastFlush = performance.now()
    const first = !this.saved.has(c.id)
    this.saved.add(c.id)
    backend.savePlay({ ...c, seconds: Math.round(c.seconds) }, first || final).catch(() => undefined)
  }

  private saved = new Set<string>()
}

// ---------------------------------------------------------------- analytics

export interface Totals { seconds: number, plays: number }
export interface Who {
  id: string
  name: string
  color?: string
  seconds: number
  plays: number
  last: number
  clients: string[]
}
export interface TopEntry {
  groupId: string
  kind: PlayKind
  title: string
  image?: string
  seconds: number
  plays: number
  last: number
  sub?: string
  who?: Who[]
}
export interface Analytics {
  all: Totals
  week: Totals
  month: Totals
  byKind: Record<'live' | 'movie' | 'series' | 'other', number>
  /** Last 30 days, oldest first: minutes per kind */
  days: { day: number, live: number, movie: number, series: number, other: number }[]
  /** 24 buckets: seconds watched per hour of day */
  hours: number[]
  topChannels: TopEntry[]
  topMovies: TopEntry[]
  topSeries: TopEntry[]
  recent: Play[]
  streak: number
  firstPlay?: number
  /** Everyone's view (admins): watch time per profile, most first */
  byUser: Who[]
}

const kindBucket = (k: PlayKind): 'live' | 'movie' | 'series' | 'other' =>
  k === 'live' || k === 'catchup' ? 'live' : k === 'movie' ? 'movie' : k === 'episode' ? 'series' : 'other'
const startOfDay = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Your own history, or (admins) everyone's, optionally just one profile's */
export async function analytics (scope: 'me' | 'everyone' = 'me', onlyUser?: string): Promise<Analytics> {
  let plays = scope === 'everyone' ? await get<Play[]>('/api/admin/plays') : await backend.plays()
  const everyone = scope === 'everyone'
  const byUser = new Map<string, Who>()
  if (everyone) {
    for (const p of plays) {
      const id = p.userId ?? '?'
      const w = byUser.get(id) ?? {
        id,
        name: p.userName ?? 'Someone',
        color: p.userColor,
        seconds: 0,
        plays: 0,
        last: 0,
        clients: [],
      }
      w.seconds += p.seconds; w.plays++; w.last = Math.max(w.last, p.started)
      if (p.client && !w.clients.includes(p.client)) w.clients.push(p.client)
      byUser.set(id, w)
    }
    if (onlyUser) plays = plays.filter((p) => p.userId === onlyUser)
  }
  plays = plays.sort((a, b) => a.started - b.started)
  const now = Date.now()
  const today = startOfDay(now)
  const a: Analytics = {
    all: { seconds: 0, plays: 0 },
    week: { seconds: 0, plays: 0 },
    month: { seconds: 0, plays: 0 },
    byKind: { live: 0, movie: 0, series: 0, other: 0 },
    days: Array.from({ length: 30 }, (_, i) => ({
      day: today - (29 - i) * 86400_000,
      live: 0,
      movie: 0,
      series: 0,
      other: 0,
    })),
    hours: new Array(24).fill(0),
    topChannels: [],
    topMovies: [],
    topSeries: [],
    recent: [],
    streak: 0,
    firstPlay: plays[0]?.started,
    byUser: [...byUser.values()].sort((x, y) => y.seconds - x.seconds),
  }
  const groups = new Map<string, TopEntry>()
  const activeDays = new Set<number>()
  for (const p of plays) {
    const b = kindBucket(p.kind)
    a.all.seconds += p.seconds; a.all.plays++
    if (p.started > now - 7 * 86400_000) { a.week.seconds += p.seconds; a.week.plays++ }
    if (p.started > now - 30 * 86400_000) { a.month.seconds += p.seconds; a.month.plays++ }
    a.byKind[b] += p.seconds
    const d = startOfDay(p.started)
    activeDays.add(d)
    const di = Math.round((d - a.days[0].day) / 86400_000)
    if (di >= 0 && di < 30) a.days[di][b] += p.seconds / 60
    a.hours[new Date(p.started).getHours()] += p.seconds
    const key = (b === 'live' ? 'ch:' : b === 'movie' ? 'mv:' : b === 'series' ? 'se:' : 'ot:') + p.groupId
    const g = groups.get(key) ?? {
      groupId: p.groupId,
      kind: p.kind,
      title: p.title,
      image: p.image,
      seconds: 0,
      plays: 0,
      last: 0,
    }
    g.seconds += p.seconds; g.plays++
    if (everyone && p.userId) {
      g.who ??= []
      let w = g.who.find((x) => x.id === p.userId)
      if (!w) {
        w = {
          id: p.userId,
          name: p.userName ?? 'Someone',
          color: p.userColor,
          seconds: 0,
          plays: 0,
          last: 0,
          clients: [],
        }
        g.who.push(w)
      }
      w.seconds += p.seconds; w.plays++
    }
    if (p.started >= g.last) {
      g.last = p.started
      g.title = p.title
      g.image = p.image ?? g.image
      g.sub = p.sub
    }
    groups.set(key, g)
  }
  const top = (prefix: string) =>
    [...groups.entries()].filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v)
      .sort((x, y) => y.seconds - x.seconds)
      .slice(0, 10)
  a.topChannels = top('ch:'); a.topMovies = top('mv:'); a.topSeries = top('se:')
  for (const g of groups.values()) g.who?.sort((x, y) => y.seconds - x.seconds)
  a.recent = plays.slice(everyone ? -60 : -30).reverse()
  // Days in a row (ending today or yesterday) with something watched
  let d = activeDays.has(today) ? today : today - 86400_000
  while (activeDays.has(d)) { a.streak++; d = startOfDay(d - 43200_000) }
  return a
}

export const clearHistory = () => backend.clearHistory()

export const fmtWatch = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

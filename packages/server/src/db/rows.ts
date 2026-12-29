// Row <-> object mapping for the content tables.

import type { Channel, Movie, Series, Episode, Group, Programme } from '@broadcastr/core/types'
import { versionKey } from '@broadcastr/core/lib/variants'
import { tidyName } from '@broadcastr/core/lib/tidyName'
import { j, pj, type Db, type Row } from './sqlite'

/** What an admin calls a channel and the picture it has (data/looks.ts keeps them, and hands them over here) */
export interface Look { name?: string, logo?: string }
let looks: { byId: ReadonlyMap<string, Look>, byKey: ReadonlyMap<string, Look> } | undefined
export function setLooks (byId: ReadonlyMap<string, Look>, byKey: ReadonlyMap<string, Look>) {
  looks = byId.size ? { byId, byKey } : undefined
}
/** Whether channels are shown without their provider's tag ("US| …"): a setting, handed over by the server */
let tidy = false
export function setTidy (on: boolean) { tidy = on }

/** What a channel is shown as: the name an admin gave it, else its own, without its tag where that is asked for */
export const shownName = (c: Pick<Channel, 'id' | 'sourceId' | 'name'>): string =>
  lookOf(c)?.name ?? (tidy ? tidyName(c.name) : c.name)

/** (a version the provider adds later has the look of the channel it is a version of) */
export const lookOf = (c: Pick<Channel, 'id' | 'sourceId' | 'name'>): Look | undefined =>
  looks && (looks.byId.get(c.id) ?? looks.byKey.get(versionKey(c)))

export const CHANNEL_COLS = 'id, source_id, name, grp, logo, tvg_id, url, stream_id, num, archive_days, catchup, extra'
export function toChannel (r: Row): Channel {
  const c: Channel = {
    id: r.id as string,
    sourceId: r.source_id as string,
    name: r.name as string,
    group: r.grp as string,
  }
  if (r.logo) c.logo = r.logo as string
  if (r.tvg_id) c.tvgId = r.tvg_id as string
  if (r.url) c.url = r.url as string
  if (r.stream_id !== null && r.stream_id !== undefined) c.streamId = Number(r.stream_id)
  if (r.num !== null && r.num !== undefined) c.num = Number(r.num)
  if (r.archive_days) c.archiveDays = Number(r.archive_days)
  if (r.catchup) c.catchup = pj(r.catchup)
  if (r.extra) Object.assign(c, pj(r.extra))
  if (c.catchup) hide(c.catchup, 'source')
  // Every channel is made here, so here it gets the name and the picture an admin gave it. What it is called by
  // its provider stays with it (`given`): which channels are one, their quality and their guide go by that.
  // The same for a name without its provider's tag.
  const look = looks && lookOf(c)
  const shown = look?.name ?? (tidy ? tidyName(c.name) : c.name)
  if (shown !== c.name) { c.given = c.name; c.name = shown }
  if (look?.logo) c.logo = look.logo
  return hide(c, 'url', 'tvgName')
}
export function channelParams (c: Channel & { extra?: Record<string, unknown> }) {
  return [
    c.id,
    c.sourceId,
    c.name,
    c.group,
    c.logo ?? null,
    c.tvgId ?? null,
    c.url ?? null,
    c.streamId ?? null,
    c.num ?? null,
    c.archiveDays ?? null,
    j(c.catchup),
    j(c.extra),
  ] as const
}

export const MOVIE_COLS = 'id, source_id, name, grp, poster, rating, year, added, url, stream_id, ext, extra'
const MOVIE_EXTRA = ['duration', 'media', 'plot', 'backdrop'] as const
export function toMovie (r: Row): Movie {
  const m: Movie = {
    id: r.id as string,
    sourceId: r.source_id as string,
    name: r.name as string,
    group: r.grp as string,
  }
  if (r.poster) m.poster = r.poster as string
  if (r.rating) m.rating = Number(r.rating)
  if (r.year) m.year = r.year as string
  if (r.added) m.added = Number(r.added)
  if (r.url) m.url = r.url as string
  if (r.stream_id !== null && r.stream_id !== undefined) m.streamId = Number(r.stream_id)
  if (r.ext) m.ext = r.ext as string
  if (r.extra) Object.assign(m, pj(r.extra))
  return hide(m, 'path', 'url')
}

/**
 * Provider addresses (they often carry the account's login) and library file paths stay on the
 * server: kept on the object for the code that plays it, but left out of JSON sent to clients.
 */
function hide<T extends object> (o: T, ...keys: string[]): T {
  for (const k of keys) {
    const v = (o as Record<string, unknown>)[k]
    if (v !== undefined) {
      Object.defineProperty(o, k, { value: v, enumerable: false, writable: true, configurable: true })
    }
  }
  return o
}

/** A changed copy of a row that keeps what `hide` hid (a plain `{ ...row }` would drop it) */
export function copyRow<T extends object> (o: T, patch: Partial<T>): T {
  const copy = Object.create(Object.getPrototypeOf(o), Object.getOwnPropertyDescriptors(o)) as T
  return Object.assign(copy, patch)
}
export function movieParams (m: Movie & { path?: string }) {
  const extra: Record<string, unknown> = {}
  for (const k of MOVIE_EXTRA) if (m[k] !== undefined) extra[k] = m[k]
  if (m.path) extra.path = m.path
  return [
    m.id,
    m.sourceId,
    m.name,
    m.group,
    m.poster ?? null,
    m.rating ?? null,
    m.year ?? null,
    m.added ?? null,
    m.url ?? null,
    m.streamId ?? null,
    m.ext ?? null,
    Object.keys(extra).length ? JSON.stringify(extra) : null,
  ] as const
}

export const SERIES_COLS = 'id, source_id, name, grp, poster, plot, rating, year, series_id, added, extra'
export function toSeries (r: Row): Series {
  const x: Series = {
    id: r.id as string,
    sourceId: r.source_id as string,
    name: r.name as string,
    group: r.grp as string,
  }
  if (r.poster) x.poster = r.poster as string
  if (r.plot) x.plot = r.plot as string
  if (r.rating) x.rating = Number(r.rating)
  if (r.year) x.year = r.year as string
  if (r.series_id !== null && r.series_id !== undefined) x.seriesId = Number(r.series_id)
  if (r.added) x.added = Number(r.added)
  if (r.extra) Object.assign(x, pj(r.extra))
  return x
}
export function seriesParams (x: Series & { extra?: Record<string, unknown> }) {
  return [
    x.id,
    x.sourceId,
    x.name,
    x.group,
    x.poster ?? null,
    x.plot ?? null,
    x.rating ?? null,
    x.year ?? null,
    x.seriesId ?? null,
    x.added ?? null,
    j(x.extra),
  ] as const
}

export const EPISODE_COLS = 'id, series_key, season, episode, title, url, stream_id, ext, plot, duration, image, extra'
export function toEpisode (r: Row): Episode {
  const e: Episode = {
    id: r.id as string,
    seriesKey: r.series_key as string,
    season: Number(r.season),
    episode: Number(r.episode),
    title: r.title as string,
  }
  if (r.url) e.url = r.url as string
  if (r.stream_id !== null && r.stream_id !== undefined) e.streamId = Number(r.stream_id)
  if (r.ext) e.ext = r.ext as string
  if (r.plot) e.plot = r.plot as string
  if (r.duration) e.duration = Number(r.duration)
  if (r.image) e.image = r.image as string
  if (r.extra) Object.assign(e, pj(r.extra))
  return hide(e, 'path', 'url')
}
export function episodeParams (e: Episode & { path?: string }) {
  const extra: Record<string, unknown> = {}
  if (e.media) extra.media = e.media
  if (e.airDate) extra.airDate = e.airDate
  if (e.last) extra.last = e.last
  if (e.path) extra.path = e.path
  return [
    e.id,
    e.seriesKey,
    e.season,
    e.episode,
    e.title,
    e.url ?? null,
    e.streamId ?? null,
    e.ext ?? null,
    e.plot ?? null,
    e.duration ?? null,
    e.image ?? null,
    Object.keys(extra).length ? JSON.stringify(extra) : null,
  ] as const
}

export function toGroup (r: Row): Group {
  return {
    id: r.id as string,
    sourceId: r.source_id as string,
    kind: r.kind as Group['kind'],
    name: r.name as string,
    count: Number(r.count),
    order: Number(r.sort),
  }
}

export const PROGRAMME_COLS = 'id, epg_key, start, stop, title, descr, sub, is_new, genre, cat, extra'
export function toProgramme (r: Row): Programme {
  const p: Programme = {
    id: Number(r.id),
    epgKey: r.epg_key as string,
    start: Number(r.start),
    stop: Number(r.stop),
    title: r.title as string,
  }
  if (r.descr) p.desc = r.descr as string
  if (r.sub) p.sub = r.sub as string
  if (r.is_new) p.isNew = true
  if (r.genre) p.genre = r.genre as string
  if (r.cat) p.cat = r.cat as string
  if (r.extra) Object.assign(p, pj(r.extra))
  return p
}

/** These channels, in this order, without those that are gone */
export function channelsByIds (db: Db, ids: string[]): Channel[] {
  const out: Channel[] = []
  const st = db.stmt(`SELECT ${CHANNEL_COLS} FROM channels WHERE id = ?`)
  for (const id of ids) { const r = st.get(id); if (r) out.push(toChannel(r as Record<string, unknown>)) }
  return out
}

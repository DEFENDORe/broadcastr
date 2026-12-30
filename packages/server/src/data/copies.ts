// Which copies of a movie or a show are one title: by their names, or because TMDB matched them to the same one
// (core/src/lib/vodVersions.ts puts them together).

import type { Art } from '@broadcastr/core/lib/artInfo'
import type { Movie, Series } from '@broadcastr/core/types'
import { fits, named, titled } from '@broadcastr/core/lib/sameTitle'
import { fold } from '@broadcastr/core/lib/searchWords'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { mergeVod, vodKey, sortVersions, setPreferredLang } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import type { Catalog } from './catalog'
import type { Viewer } from './viewer'

/** What a provider's title is shown as */
interface Shown {
  title: string
  year?: string
  poster?: string
  /** The title as a search compares it */
  folded: string
}
const shownAs = (title: string, year?: string | null, poster?: string | null): Shown =>
  ({ title, year: year ?? undefined, poster: poster ?? undefined, folded: fold(title) })

export class Copies {
  constructor (
    private app: App,
    private catalog: Catalog,
    /** A movie or a show by its id */
    private title: (kind: 'movie' | 'series', id: string) => Movie | Series | undefined
  ) {}
  private get db () { return this.app.db }

  /**
   * A title from your own folders shows as TMDB matched it (by hand or automatically): its proper
   * title and year, and TMDB's poster when the folder has none of its own. Plex, Jellyfin, Emby and
   * IPTV titles keep their own names.
   */
  matched<T extends Movie | Series> (x: T): T {
    if (!x.sourceId.startsWith('lib:')) return x
    const a = this.db.docs<Art>('art').get(x.id)
    if (!a || a.manual === 'none' || !a.tmdbId) return x
    return { ...x, name: a.title || x.name, year: a.year || x.year, poster: x.poster || a.poster }
  }

  /**
   * TMDB matches by title id, and the titles per match (copies TMDB says are the same film or show). `alone`:
   * those somebody matched by themselves, which go by their match and not by what they are called.
   */
  private tmdb = new Map<string, {
    v: string, byId: Map<string, number>, byTmdb: Map<number, string[]>, alone: Set<string>
    shown: Map<string, Shown>
  }>()

  tmdbIndex (kind: 'movie' | 'series') {
    const v = this.app.v('matches', kind === 'movie' ? 'movies' : 'series')
    const hit = this.tmdb.get(kind)
    if (hit?.v === v) return hit
    const byId = new Map<string, number>(), byTmdb = new Map<number, string[]>(), alone = new Set<string>()
    const shown = new Map<string, Shown>()
    const table = kind === 'movie' ? 'movies' : 'series'
    for (const r of this.db.stmt(
      `SELECT a.id AS id, json_extract(a.data, '$.tmdbId') AS t, json_extract(a.data, '$.manual') AS m,
        json_extract(a.data, '$.alone') AS own, json_extract(a.data, '$.title') AS title,
        json_extract(a.data, '$.year') AS year, json_extract(a.data, '$.poster') AS poster,
        x.name AS name, x.year AS made, x.source_id AS source
      FROM art a JOIN ${table} x ON x.id = a.id
      WHERE json_extract(a.data, '$.tmdbId') IS NOT NULL OR json_extract(a.data, '$.alone')`
    ).iterate() as Iterable<{
      id: string, t: number | null, m: unknown, own: unknown, title: string | null, year: string | null,
      poster: string | null, name: string, made: string | null, source: string
    }>) {
      if (r.own) alone.add(r.id)
      if (r.m === 'none' || !r.t) continue
      byId.set(r.id, r.t)
      const l = byTmdb.get(r.t); if (l) l.push(r.id); else byTmdb.set(r.t, [r.id])
      if (r.title && !isOwnSource(r.source) && (r.m || this.agree(kind, r.name, r.made, r.title, r.year))) {
        shown.set(r.id, shownAs(r.title, r.year, r.poster))
      }
    }
    const idx = { v, byId, byTmdb, alone, shown }
    this.tmdb.set(kind, idx)
    return idx
  }

  /**
   * Is a title's match beyond doubt? TMDB is searched for whatever a provider writes, and its nearest answer may be
   * another film: that is good enough for a missing picture, but not to call it so. Remembered, as lists are long.
   */
  private agreed = new Map<string, boolean>()
  private agree (kind: 'movie' | 'series', name: string, made: string | null, title: string, year: string | null) {
    const key = [kind, name, made, title, year].join('\0')
    let yes = this.agreed.get(key)
    if (yes === undefined) {
      if (this.agreed.size > 200_000) this.agreed.clear()
      yes = fits(kind, named(name, made ?? undefined), titled(title, year ?? undefined)) > 0
      this.agreed.set(key, yes)
    }
    return yes
  }

  /** A provider's title as TMDB has it: its proper name, year and poster. Your own have theirs (`matched`). */
  named<T extends Movie | Series> (kind: 'movie' | 'series', x: T): T {
    const { shown, byId } = this.tmdbIndex(kind)
    // (without a match, as another copy of it is; with one that is in doubt, as nothing)
    const as = shown.get(x.id)
      ?? (byId.has(x.id) ? undefined : x.versions?.map((c) => shown.get(c.id)).find(Boolean))
    if (!as || isOwnSource(x.sourceId)) return x
    return { ...x, title: as.title, year: as.year ?? x.year, poster: as.poster ?? x.poster }
  }

  /** A title was matched just now: known at once, without reading them all again */
  learned (kind: 'movie' | 'series', art: Art) {
    const idx = this.tmdbIndex(kind)
    const { id, tmdbId, title } = art
    if (!tmdbId || !title) return
    const was = idx.byId.get(id)
    if (was !== tmdbId) {
      if (was) idx.byTmdb.set(was, (idx.byTmdb.get(was) ?? []).filter((x) => x !== id))
      idx.byId.set(id, tmdbId)
      const l = idx.byTmdb.get(tmdbId); if (l) l.push(id); else idx.byTmdb.set(tmdbId, [id])
    }
    idx.shown.set(id, shownAs(title, art.year, art.poster))
  }

  private tmdbOf (kind: 'movie' | 'series') {
    const m = this.tmdbIndex(kind).byId
    return (x: { id: string }) => m.get(x.id)
  }

  private aloneOf (kind: 'movie' | 'series') {
    const own = this.tmdbIndex(kind).alone
    return (x: { id: string }) => own.has(x.id)
  }

  /** Copies of the same title made one card, as the lists show them */
  asTitles<T extends Movie | Series> (viewer: Viewer, kind: 'movie' | 'series', list: T[]) {
    const titles = viewer.prefs.combineVariants
      ? mergeVod(list, viewer.prefs.qualityPref, this.tmdbOf(kind), this.aloneOf(kind)) : list
    return titles.map((x) => this.named(kind, x))
  }

  /** The titles by what copies of them have in common (`vodKey`) */
  private vodIndex = new Map<string, {
    v: string
    map: Map<string, { id: string, year?: string, sourceId: string }[]>
  }>()

  /** Every copy of this movie/show across enabled sources (this one included), best first. */
  versionsOf<T extends Movie | Series> (viewer: Viewer, kind: 'movie' | 'series', item: T): T[] {
    const { title, year } = vodKey(item.name, item.year)
    if (!title) return [item]
    const table = kind === 'movie' ? 'movies' : 'series'
    const v = this.app.v(table)
    let idx = this.vodIndex.get(kind)
    if (!idx || idx.v !== v) {
      const map = new Map<string, { id: string, year?: string, sourceId: string }[]>()
      for (const r of this.db.stmt(
        `SELECT id, name, year, source_id FROM ${table}`
      ).iterate() as Iterable<{ id: string, name: string, year: string | null, source_id: string }>) {
        const k = vodKey(r.name, r.year ?? undefined)
        if (!k.title) continue
        const e = { id: r.id, year: k.year, sourceId: r.source_id }
        const l = map.get(k.title); if (l) l.push(e); else map.set(k.title, [e])
      }
      idx = { v, map }
      this.vodIndex.set(kind, idx)
    }
    const enabled = new Set(this.catalog.enabledIds())
    const tm = this.tmdbIndex(kind)
    // (one matched by itself is a title of its own: it goes by its match alone, and those of its name without it)
    const same = tm.alone.has(item.id) ? [] : (idx.map.get(title) ?? []).filter((e) =>
      enabled.has(e.sourceId) && !tm.alone.has(e.id)
      && (!e.year || !year || Math.abs(Number(e.year) - Number(year)) <= 1))
    // …and every copy TMDB matched to the same film or show as any of those, whatever its name
    const ids = new Set(same.map((e) => e.id))
    for (const id of [item.id, ...ids]) {
      const t = tm.byId.get(id)
      if (t) for (const other of tm.byTmdb.get(t) ?? []) ids.add(other)
    }
    ids.add(item.id)
    if (ids.size <= 1) return [item]
    const rows = [...ids].map((id) => this.title(kind, id))
      .filter((x): x is T => !!x && enabled.has(x.sourceId))
      .map((x) => this.matched(x))
    if (rows.length <= 1) return [item]
    setPreferredLang(viewer.prefs.lang || 'en')
    return sortVersions(rows, viewer.prefs.qualityPref)
  }
}

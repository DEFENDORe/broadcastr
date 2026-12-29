// Which of TMDB's titles there are here: every title of the sources that are on, by its name and by its match.

import { cleanTitle, normTitle, type Rec } from '@broadcastr/core/lib/tmdb'
import { atOnce, paced } from './steps'
import type { Viewer } from './viewer'
import type { Meta } from './meta'

export class TitlesHere {
  constructor (private readonly meta: Meta) {}

  private lib: { v: string, map: Map<string, { id: string, kind: 'movie' | 'series', year?: string }[]> } | null = null
  /** Every title there is here, by what TMDB calls it and by the match it has */
  titles (enabled: Set<string>) {
    const v = this.titlesKey(enabled)
    if (!this.lib || this.lib.v !== v) atOnce(this.readTitles(enabled, v))
    return this.lib!.map
  }
  private titlesKey = (enabled: Set<string>) =>
    this.meta.app.v('movies', 'series', 'matches') + '|' + [...enabled].join()
  private reading?: { v: string, run: Promise<void> }
  /** The same a little at a time: awaited before anything asks for them, as it is a second's work for a big library */
  async titlesFirst (enabled: Set<string>): Promise<void> {
    // (there may be more of them by the time they are read)
    for (let i = 0; i < 5; i++) {
      const v = this.titlesKey(enabled)
      if (this.lib?.v === v) return
      if (this.reading?.v !== v) {
        const mine = { v, run: paced(this.readTitles(enabled, v)).finally(() => {
          if (this.reading === mine) this.reading = undefined
        }) }
        this.reading = mine
      }
      await this.reading!.run
    }
  }
  private * readTitles (enabled: Set<string>, v: string): Generator<undefined, void> {
    {
      const m = new Map<string, { id: string, kind: 'movie' | 'series', year?: string }[]>()
      const known = new Map<string, 'movie' | 'series'>()
      // (matched by hand, it is that film whatever it is called: its name finds it for no other)
      const byHand = new Set(this.meta.db.all<{ id: string }>(
        "SELECT id FROM art WHERE json_type(data, '$.manual') = 'integer' OR json_extract(data, '$.alone')"
      ).map((r) => r.id))
      const add = (id: string, kind: 'movie' | 'series', name: string, year?: string) => {
        known.set(id, kind)
        if (byHand.has(id)) return
        const { title, year: y } = cleanTitle(name)
        const k = kind + ':' + normTitle(title)
        const e = { id, kind, year: year || y }
        const l = m.get(k); if (l) l.push(e); else m.set(k, [e])
      }
      for (const [table, kind] of [['movies', 'movie'], ['series', 'series']] as const) {
        const st = this.meta.db.stmt(`SELECT rowid AS at, id, name, year, source_id FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 500`)
        for (let last = 0; ;) {
          const rows = st.all(last) as any[]
          if (this.titlesKey(enabled) !== v) return
          for (const r of rows) if (enabled.has(r.source_id)) add(r.id, kind, r.name, r.year ?? undefined)
          yield
          if (rows.length < 500) break
          last = Number(rows[rows.length - 1].at)
        }
      }
      // (a film and a show may have the same number there, and there may be several copies of either)
      for (const a of this.meta.db.stmt("SELECT id, json_extract(data, '$.tmdbId') tmdb FROM art").iterate() as Iterable<{
        id: string, tmdb: number | null
      }>) {
        const kind = a.tmdb ? known.get(a.id) : undefined
        if (!kind) continue
        const k = `tmdb:${a.tmdb}`
        const l = m.get(k); if (l) l.push({ id: a.id, kind }); else m.set(k, [{ id: a.id, kind }])
      }
      this.lib = { v, map: m }
    }
  }

  /** `viewer`: who asks. What a kids profile isn't shown in a list isn't offered to it here either. */
  inLibrary (recs: Rec[], enabled: Set<string>, viewer: Viewer): Record<number, string> {
    const map = this.titles(enabled)
    const out: Record<number, string> = {}
    const theirs = (e: { id: string, kind: 'movie' | 'series' }) => {
      if (!viewer.kids) return true
      const x = e.kind === 'movie' ? this.meta.queries.movie(e.id) : this.meta.queries.series(e.id)
      return !!x && this.meta.queries.kidsOk(viewer, x)
    }
    for (const r of recs) {
      const byId = map.get(`tmdb:${r.tmdbId}`)?.find((e) => e.kind === r.kind && theirs(e))
      if (byId) { out[r.tmdbId] = byId.id; continue }
      const list = map.get(r.kind + ':' + normTitle(r.title))
      const hit = list?.find((e) =>
        (!r.year || !e.year || Math.abs(Number(e.year) - Number(r.year)) <= 1) && theirs(e))
      if (hit) out[r.tmdbId] = hit.id
    }
    return out
  }
}

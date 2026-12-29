// What TMDB knows of a programme that is on TV: its poster, who is in it, what it is about. Asked only when
// somebody looks at that programme, never for a whole guide, and by the same careful rule that colours the guide
// (hitOfTmdb): a film's poster on the wrong programme is worse than none. Which title a programme is, is kept
// with everything else of TMDB's and goes when that does (Meta.forgetOld).

import { bareTitle, hitOfTmdb, kindKey, nothingOn, type TmdbHit } from '@broadcastr/core/lib/genre'
import type { OnTv } from '@broadcastr/core/lib/tmdb'
import type { Meta } from './meta'
import type { Viewer } from './viewer'

const DAY = 86400_000
/** How long a title found is that title, and how long TMDB not knowing one is */
const KNOWN = 100 * DAY
const UNKNOWN = 14 * DAY
/** People shown of a cast */
const CAST = 12

interface Kept { at: number, kind?: 'movie' | 'series', tmdbId?: number, poster?: string, year?: string }

export class ProgrammesOnTv {
  private running = new Map<string, Promise<Kept | null>>()

  constructor (private meta: Meta) {}

  /** Which title a programme called this and so long is, if TMDB has one that is plainly it */
  private which (title: string, minutes: number): Promise<Kept | null> {
    const key = kindKey(title)
    if (nothingOn(title) || key.length < 2) return Promise.resolve(null)
    // (what runs for an hour and a quarter is the film of that name, what is shorter the show)
    const id = `ontv:${minutes >= 75 ? 'm' : 't'}:${key}`
    const kept = this.meta.cacheGet<Kept>(id)
    if (kept && (Date.now() - kept.at < (kept.tmdbId ? KNOWN : UNKNOWN) || !this.meta.on)) {
      return Promise.resolve(kept)
    }
    if (!this.meta.on) return Promise.resolve(null)
    const going = this.running.get(id)
    if (going) return going
    const p = (async () => {
      try {
        const r = await this.meta.ask<{ results?: TmdbHit[] }>(
          '/search/multi', { query: bareTitle(title).slice(0, 100), include_adult: 'false' }
        )
        const hit = hitOfTmdb(Array.isArray(r.results) ? r.results : [], title, minutes)
        const found: Kept = { at: Date.now() }
        if (hit && typeof hit.id === 'number') {
          found.kind = hit.media_type === 'movie' ? 'movie' : 'series'
          found.tmdbId = hit.id
          found.poster = typeof hit.poster_path === 'string' ? this.meta.tmdb.img(hit.poster_path, 'w342') : undefined
          const date = hit.release_date ?? hit.first_air_date
          found.year = typeof date === 'string' && /^\d{4}/.test(date) ? date.slice(0, 4) : undefined
        }
        this.meta.cachePut(id, found)
        return found
      } catch {
        // (TMDB is out of reach or the key is refused: nothing is kept, so it is asked again another time)
        return null
      } finally { this.running.delete(id) }
    })()
    this.running.set(id, p)
    return p
  }

  /** `enabled`: the sources that are on, to say whether the title is among the movies and series `viewer` has here */
  async about (
    title: string, minutes: number, region: string, enabled: Set<string>, viewer: Viewer
  ): Promise<OnTv | null> {
    const which = await this.which(title, minutes)
    if (!which?.tmdbId || !which.kind) return null
    const d = await this.meta.byTmdb(which.kind, which.tmdbId, region)
    const name = d?.title || bareTitle(title)
    const asked = [{ tmdbId: which.tmdbId, kind: which.kind, title: name }]
    const here = this.meta.here.inLibrary(asked, enabled, viewer)[which.tmdbId]
    return {
      tmdbId: which.tmdbId,
      kind: which.kind,
      title: name,
      year: d?.release?.slice(0, 4) || which.year,
      poster: which.poster,
      backdrop: d?.backdrops[0],
      tagline: d?.tagline,
      overview: d?.overview,
      genres: d?.genres ?? [],
      runtime: d?.runtime,
      certification: d?.certification,
      vote: d?.vote,
      cast: (d?.cast ?? []).slice(0, CAST),
      ...(here ? { here } : {}),
    }
  }
}

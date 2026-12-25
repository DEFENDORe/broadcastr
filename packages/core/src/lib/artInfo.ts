// Artwork/detail fields and Xtream info parsing.


export interface Art {
  id: string
  /** Proper title (from TMDB) */
  title?: string
  poster?: string
  backdrop?: string
  plot?: string
  rating?: number
  year?: string
  genre?: string
  /** TMDB's numbers for its genres: what the genre groups go by (core/src/lib/discover.ts) */
  genres?: number[]
  cast?: string
  director?: string
  runtime?: number // minutes
  trailer?: string // YouTube id
  tmdbId?: number
  /** Matched by hand (a TMDB id), or 'none' = never match automatically */
  manual?: number | 'none'
  /**
   * Matched by hand as a title of its own, apart from the copies it was listed with: only what has the same
   * match goes with it, whatever it is called
   */
  alone?: boolean
  /** Age rating (e.g. PG-13, TV-14), for kids profiles */
  cert?: string
  /** What has been tried (so we don't keep asking) */
  provider?: number
  tmdb?: number
  tmdbMiss?: boolean
}

// ---------------------------------------------------------------- provider (Xtream)

const str = (v: unknown) =>
  (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined)
const firstUrl = (v: unknown) => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? [v] : []
  return list.map(String).find((u) => /^https?:\/\//.test(u))
}
const ytId = (v: unknown) => {
  const s = str(v)
  if (!s) return undefined
  const m = s.match(/(?:v=|youtu\.be\/|embed\/)([\w-]{11})/) ?? s.match(/^([\w-]{11})$/)
  return m?.[1]
}

/** Turns an Xtream `info` object (movie or series) into Art fields. */
export function fromXtreamInfo (info: any): Partial<Art> {
  if (!info || typeof info !== 'object') return {}
  const runtime = Number(info.episode_run_time)
    || (Number(info.duration_secs) ? Math.round(Number(info.duration_secs) / 60) : undefined)
  const rating = Number(info.rating_5based) ? Number(info.rating_5based) * 2 : Number(info.rating) || undefined
  const date = str(info.releasedate) || str(info.releaseDate) || str(info.release_date)
  return {
    poster: firstUrl(info.movie_image) || firstUrl(info.cover) || firstUrl(info.cover_big),
    backdrop: firstUrl(info.backdrop_path),
    plot: str(info.plot) || str(info.description),
    genre: str(info.genre),
    cast: str(info.cast) || str(info.actors),
    director: str(info.director),
    runtime: runtime && runtime > 0 ? runtime : undefined,
    rating: rating && rating > 0 ? Math.min(10, rating) : undefined,
    year: date?.match(/\d{4}/)?.[0],
    trailer: ytId(info.youtube_trailer),
    tmdbId: Number(info.tmdb_id) || undefined,
  }
}

export const merge = (base: Art, add: Partial<Art>): Art => {
  const out = { ...base }
  for (const [k, v] of Object.entries(add)) {
    if (v !== undefined && v !== '' && (out as any)[k] === undefined) (out as any)[k] = v
  }
  return out
}


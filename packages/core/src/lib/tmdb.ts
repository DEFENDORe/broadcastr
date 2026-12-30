// TMDB (themoviedb.org) response parsing.
// This product uses the TMDB API but is not endorsed or certified by TMDB.

import { displayTitle, isPlainYear } from './vodVersions'
import type { Art } from './artInfo'

export type ImgFn = (path: string | null | undefined, size: string) => string | undefined
export const tmdbImg = (base = 'https://image.tmdb.org/t/p'): ImgFn => (path, size) =>
  path ? `${base}/${size}${path}` : undefined

/** "|EN| The Batman (2022) 4K" → { title: "The Batman", year: "2022" } */
export function cleanTitle (name: string): { title: string, year?: string } {
  let t = displayTitle(name) // tags, quality and trailing actor names removed
    // (between bars it is a tag whatever it says; before a dash or a colon only a known one is: leadTag.ts)
    .replace(/^\s*(\|[^|]{1,8}\|\s*|[A-Z]{2,4}\s*\|\s*)+/, '')
  const found = t.match(/[([]\s*((?:19|20)\d{2})\s*[)\]]|\s-\s*((?:19|20)\d{2})\s*$|\s((?:19|20)\d{2})\s*$/)
  const ym = found && (found[1] || isPlainYear(found[2] ?? found[3])) ? found : null
  const year = ym?.[1] ?? ym?.[2] ?? ym?.[3]
  if (ym) t = t.slice(0, ym.index)
  t = t.replace(
    /\b(4k|uhd|fhd|hd|sd|hevc|h\.?26[45]|x26[45]|multi[- ]?(sub|audio)|vostfr|subbed|dubbed|1080p|720p|2160p)\b/gi,
    ' '
  )
    .replace(/[._]+/g, ' ').replace(/\s+[-|:]\s*$/, '').replace(/\s+/g, ' ').trim()
  return { title: t || name, year }
}

/**
 * Search terms to try for a title, best first: the cleaned title, then without a country tag
 * ("(US)"), a season marker ("S01", "Season 2"), or a subtitle after a colon / dash.
 */
export function titleQueries (name: string): { queries: string[], year?: string } {
  const { title, year } = cleanTitle(name)
  const out: string[] = []
  // (one letter is only asked for when it is all there is of a title: "9", "X", "M")
  const add = (t: string) => {
    t = t.replace(/\s+/g, ' ').trim()
    if ((t.length > 1 || (t && t === title)) && !out.includes(t)) out.push(t)
  }
  add(title)
  // "Harry Potter 5 Harry Potter And The Order Of The Phoenix Extended": the series and its number first, and the cut
  const bare = title.replace(/\s+(?:extended|remastered|uncut|unrated|theatrical)(?:\s+(?:cut|edition|version))?$/i, '')
  add(bare.replace(/^(.{4,}?)\s+\d{1,2}\b.*?\s(\1\b.*)$/i, '$2'))
  const noCountry = title.replace(
    /\s*[([]\s*(US|UK|AU|CA|NZ|IE|FR|DE|IT|ES|NL|BE|SE|NO|DK|FI|PL|PT|BR|MX|IN|JP|KR)\s*[)\]]\s*/gi,
    ' '
  )
  add(noCountry)
  const noSeason = noCountry.replace(
    /\s*(\bS\d{1,2}\b|\bseason\s*\d+\b|\bseries\s*\d+\b|\bcomplete\b|\bmini[- ]?series\b).*$/i,
    ''
  )
  add(noSeason)
  add(noSeason.replace(/\s*[:\-–]\s.*$/, ''))
  add(noSeason.replace(/^the\s+/i, ''))
  add(noSeason.replace(/\s*&\s*/g, ' and '))
  return { queries: out.slice(0, 5), year }
}

export interface CastMember { id: number, name: string, character?: string, photo?: string }
export interface CrewMember { id: number, name: string, job: string }
export interface Review { author: string, rating?: number, content: string, url?: string, date?: string }
export interface Rec {
  tmdbId: number
  kind: 'movie' | 'series'
  title: string
  year?: string
  poster?: string
  vote?: number
}
export interface Video { key: string, name: string, type: string }

export interface Details {
  id: string
  tmdbId: number
  kind: 'movie' | 'series'
  at: number
  title: string
  originalTitle?: string
  tagline?: string
  overview?: string
  genres: string[]
  runtime?: number
  release?: string
  status?: string
  certification?: string
  vote?: number
  votes?: number
  language?: string
  countries: string[]
  companies: string[]
  networks: string[]
  budget?: number
  revenue?: number
  seasons?: number
  episodes?: number
  imdb?: string
  homepage?: string
  cast: CastMember[]
  crew: CrewMember[]
  videos: Video[]
  reviews: Review[]
  recs: Rec[]
  backdrops: string[]
  logo?: string
}

/** What TMDB knows of a programme that is on TV (data/onTv.ts): enough for its card, not a title's whole page */
export interface OnTv {
  tmdbId: number
  kind: 'movie' | 'series'
  title: string
  year?: string
  poster?: string
  backdrop?: string
  tagline?: string
  overview?: string
  genres: string[]
  runtime?: number
  certification?: string
  vote?: number
  cast: CastMember[]
  /** The same title among the movies or series here, if there is one */
  here?: string
}

export interface Person {
  id: number
  name: string
  photo?: string
  bio?: string
  born?: string
  died?: string
  place?: string
  dept?: string
  credits: (Rec & { character?: string, job?: string })[]
  imdb?: string
}

export interface EpisodeInfo {
  name?: string
  overview?: string
  air?: string
  vote?: number
  still?: string
  runtime?: number
}

const yearOf = (d?: string) => d?.slice(0, 4) || undefined

function certification (raw: any, kind: 'movie' | 'series', region: string): string | undefined {
  const want = [region, 'CA', 'US']
  if (kind === 'movie') {
    const list: any[] = raw.release_dates?.results ?? []
    for (const r of want) {
      const hit = list.find((x) => x.iso_3166_1 === r)?.release_dates?.find((d: any) => d.certification)
      if (hit) return hit.certification
    }
  } else {
    const list: any[] = raw.content_ratings?.results ?? []
    for (const r of want) { const hit = list.find((x) => x.iso_3166_1 === r && x.rating); if (hit) return hit.rating }
  }
  return undefined
}

export function parseDetails (id: string, kind: 'movie' | 'series', r: any, img: ImgFn, region = 'US'): Details {
  const credits = kind === 'movie' ? r.credits : (r.aggregate_credits ?? r.credits)
  const cast: CastMember[] = (credits?.cast ?? []).slice(0, 24).map((c: any) => ({
    id: c.id, name: c.name, photo: img(c.profile_path, 'w185'),
    character: c.character
      || c.roles?.map((x: any) => x.character).filter(Boolean).slice(0, 2).join(' / ')
      || undefined,
  }))
  const crewJobs = new Set([
    'Director', 'Screenplay', 'Writer', 'Novel', 'Original Music Composer', 'Director of Photography',
    'Producer', 'Creator',
  ])
  const crew: CrewMember[] = []
  for (const c of r.created_by ?? []) crew.push({ id: c.id, name: c.name, job: 'Creator' })
  for (const c of credits?.crew ?? []) {
    const job = c.job || c.jobs?.[0]?.job
    if (job && crewJobs.has(job) && !crew.some((x) => x.id === c.id && x.job === job)) {
      crew.push({ id: c.id, name: c.name, job })
    }
    if (crew.length > 14) break
  }
  const videos: Video[] = (r.videos?.results ?? [])
    .filter((v: any) => v.site === 'YouTube' && v.key)
    .sort((a: any, b: any) =>
      (b.type === 'Trailer' ? 1 : 0) - (a.type === 'Trailer' ? 1 : 0) || (b.official ? 1 : 0) - (a.official ? 1 : 0))
    .slice(0, 8).map((v: any) => ({ key: v.key, name: v.name, type: v.type }))
  const reviews: Review[] = (r.reviews?.results ?? []).slice(0, 8).map((x: any) => ({
    author: x.author_details?.name || x.author || 'Anonymous',
    rating: x.author_details?.rating ?? undefined,
    content: String(x.content ?? '').replace(/\r/g, '').slice(0, 2400),
    url: x.url, date: x.created_at,
  }))
  const recs: Rec[] = (r.recommendations?.results ?? r.similar?.results ?? []).slice(0, 20).map((x: any) => ({
    tmdbId: x.id,
    kind,
    title: x.title || x.name,
    year: yearOf(x.release_date || x.first_air_date),
    poster: img(x.poster_path, 'w185'),
    vote: x.vote_average,
  }))
  const logo = (r.images?.logos ?? []).find((l: any) => l.iso_639_1 === 'en') ?? r.images?.logos?.[0]
  return {
    id,
    tmdbId: r.id,
    kind,
    at: Date.now(),
    title: r.title || r.name,
    originalTitle: (r.original_title || r.original_name) !== (r.title || r.name)
      ? (r.original_title || r.original_name)
      : undefined,
    tagline: r.tagline || undefined,
    overview: r.overview || undefined,
    genres: (r.genres ?? []).map((g: any) => g.name),
    runtime: r.runtime || r.episode_run_time?.[0] || undefined,
    release: r.release_date || r.first_air_date || undefined,
    status: r.status,
    certification: certification(r, kind, region),
    vote: r.vote_average || undefined,
    votes: r.vote_count || undefined,
    language: r.original_language,
    countries: (r.production_countries ?? []).map((c: any) => c.iso_3166_1),
    companies: (r.production_companies ?? []).slice(0, 4).map((c: any) => c.name),
    networks: (r.networks ?? []).map((n: any) => n.name),
    budget: r.budget || undefined,
    revenue: r.revenue || undefined,
    seasons: r.number_of_seasons,
    episodes: r.number_of_episodes,
    imdb: r.imdb_id || r.external_ids?.imdb_id || undefined,
    homepage: r.homepage || undefined,
    cast,
    crew,
    videos,
    reviews,
    recs,
    backdrops: (r.images?.backdrops ?? []).slice(0, 10).map((b: any) => img(b.file_path, 'w1280')!).filter(Boolean),
    logo: logo ? img(logo.file_path, 'w500') : undefined,
  }
}


/** TMDB's numbers for a title's genres: a search has them as numbers, its details with their names */
function genreIds (hit: any): number[] | undefined {
  const ids: unknown[] = Array.isArray(hit.genre_ids) ? hit.genre_ids
    : Array.isArray(hit.genres) ? hit.genres.map((g: any) => g?.id) : []
  const numbers = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 12)
  return numbers.length ? numbers : undefined
}

/** First search hit / details → the artwork fields we keep */
export function artFromTmdb (hit: any, img: ImgFn): Partial<Art> {
  const date: string | undefined = hit.release_date || hit.first_air_date
  return {
    title: hit.title || hit.name || undefined,
    tmdbId: hit.id,
    poster: img(hit.poster_path, 'w342'),
    backdrop: img(hit.backdrop_path, 'w1280'),
    plot: hit.overview || undefined,
    rating: hit.vote_average ? Math.round(hit.vote_average * 10) / 10 : undefined,
    year: date?.slice(0, 4),
    genre: Array.isArray(hit.genres) ? hit.genres.map((g: any) => g.name).join(', ') || undefined : undefined,
    genres: genreIds(hit),
    runtime: hit.runtime || hit.episode_run_time?.[0] || undefined,
  }
}

export function parsePerson (id: number, r: any, img: ImgFn): Person {
  const seen = new Set<string>()
  const credits: Person['credits'] = []
  const all = [...(r.combined_credits?.cast ?? []), ...(r.combined_credits?.crew ?? [])]
    .filter((c: any) => c.media_type === 'movie' || c.media_type === 'tv')
    .sort((a: any, b: any) => (b.vote_count ?? 0) - (a.vote_count ?? 0))
  for (const c of all) {
    const k = c.media_type + c.id
    if (seen.has(k)) continue
    seen.add(k)
    credits.push({
      tmdbId: c.id,
      kind: c.media_type === 'movie' ? 'movie' : 'series',
      title: c.title || c.name,
      year: yearOf(c.release_date || c.first_air_date),
      poster: img(c.poster_path, 'w185'),
      vote: c.vote_average,
      character: c.character || undefined,
      job: c.job || undefined,
    })
    if (credits.length >= 80) break
  }
  return {
    id,
    name: r.name,
    photo: img(r.profile_path, 'h632'),
    bio: r.biography || undefined,
    born: r.birthday || undefined,
    died: r.deathday || undefined,
    place: r.place_of_birth || undefined,
    dept: r.known_for_department,
    credits,
    imdb: r.imdb_id || r.external_ids?.imdb_id || undefined,
  }
}

export function parseSeason (res: { episodes?: any[] }, img: ImgFn): Record<number, EpisodeInfo> {
  const eps: Record<number, EpisodeInfo> = {}
  for (const e of res.episodes ?? []) {
    eps[e.episode_number] = {
      name: e.name,
      overview: e.overview || undefined,
      air: e.air_date || undefined,
      vote: e.vote_average || undefined,
      still: img(e.still_path, 'w300'),
      runtime: e.runtime || undefined,
    }
  }
  return eps
}

export const normTitle = (s: string) =>
  s.toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim()

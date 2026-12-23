// Making sense of media file names, the way Plex/Jellyfin/Kodi users name them:
//   Movies/The Matrix (1999)/The Matrix (1999).mkv
//   Movies/The.Matrix.1999.1080p.BluRay.x264.mkv
//   TV/Show Name (2005)/Season 01/Show Name - S01E02 - Episode Title.mkv
//   TV/Show.Name.S01E02E03.720p.mkv   ·   Show 1x02.avi   ·   Season 2/05 - Title.mkv

import { basename, dirname, extname } from 'node:path'

export const VIDEO_EXT = new Set([
  'mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'webm', 'flv', 'ogv', 'vob',
  'divx', '3gp',
])
export const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp']

const JUNK =
  /\b(2160p|1080p|1080i|720p|576p|480p|4k|uhd|hdr10\+?|hdr|dv|dolby ?vision|web-?dl|webrip|web|bluray|blu-ray|bdrip|brrip|remux|dvdrip|dvd|hdtv|pdtv|x26[45]|h\.?26[45]|hevc|avc|xvid|divx|aac|ac3|eac3|dts(-hd)?|truehd|atmos|ddp?5\.1|5\.1|7\.1|10bit|8bit|proper|repack|extended|unrated|remastered|imax|limited|internal|multi|subbed|dubbed)\b.*$/i

/** Folders inside a film's or a show's own, for what goes with it (the names Plex and Jellyfin look for) */
const EXTRAS = /^(samples?|trailers?|featurettes?|extras?|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes)$/i
const EXTRAS_INSIDE = /^(interviews?|shorts?)$/i

/**
 * Is this a sample, a trailer or an extra, and not a film or an episode? `path`: below the library's folder.
 * Only whole folder names and endings count: "The Big Short" and "Trailer Park Boys" have the words in them too.
 */
export function isSample (path: string, tv = false): boolean {
  const folders = path.split(/[\\/]/)
  const name = folders.pop()!.replace(/\.[a-z0-9]{2,4}$/i, '')
  // (the first folder of a TV library is a show, and there is one called "Extras")
  if (folders.some((f, i) => i === 0 ? !tv && EXTRAS.test(f) : EXTRAS.test(f) || EXTRAS_INSIDE.test(f))) return true
  if (/^(sample|trailer)\d*$|^sample-|[._-]sample$|\b(19|20)\d{2}\b.* sample$|[._-]trailer\d*$/i.test(name)) return true
  return /-(featurette|behindthescenes|deleted|extra|interview|short)s?$/i.test(name) && !parseEpisodeName(path)
}

function tidy (s: string) {
  return s.replace(/[._]+/g, ' ').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim()
}

/** "The.Matrix.1999.1080p.BluRay" → { title: "The Matrix", year: "1999" } */
export function parseMovieName (name: string): { title: string, year?: string } {
  let s = name.replace(/\.[a-z0-9]{2,4}$/i, '')
  s = s.replace(/\{(tmdb|imdb)-[^}]*\}/gi, '') // Plex/Jellyfin id hints
  const ym = /^(.*?)[\s._(\[-]+((?:19|20)\d{2})(?:[\s._)\]-]|$)/.exec(s)
  if (ym && tidy(ym[1])) return { title: tidy(ym[1]), year: ym[2] }
  s = s.replace(JUNK, '')
  return { title: tidy(s) || name }
}

/** Ids in names: "{tmdb-603}" "[imdbid-tt0133093]" */
export function idHints (p: string): { tmdb?: number, imdb?: string } {
  const tmdb = /\{tmdb-(\d+)\}|\[tmdbid-(\d+)\]|tmdbid=(\d+)/i.exec(p)
  const imdb = /\{imdb-(tt\d+)\}|\[imdbid-(tt\d+)\]/i.exec(p)
  return {
    tmdb: tmdb ? Number(tmdb[1] ?? tmdb[2] ?? tmdb[3]) : undefined,
    imdb: imdb ? (imdb[1] ?? imdb[2]) : undefined,
  }
}

export interface EpisodeName {
  show?: string
  season: number
  episode: number
  episodeEnd?: number
  title?: string
  date?: string
}

/** Episode numbers from a file name (and its season folder when the name has only a number). */
export function parseEpisodeName (file: string, seasonFolder?: string): EpisodeName | null {
  const name = basename(file, extname(file))
  let m = /^(.*?)[\s._-]*s(\d{1,3})[\s._-]*e(\d{1,4})(?:[\s._-]*(?:e|-e?)(\d{1,4}))?(.*)$/i.exec(name)
  if (m) {
    return {
      show: tidy(m[1]) || undefined,
      season: +m[2],
      episode: +m[3],
      episodeEnd: m[4] ? +m[4] : undefined,
      title: cleanEpTitle(m[5]),
    }
  }
  m = /^(.*?)[\s._-]+(\d{1,2})x(\d{1,3})(.*)$/i.exec(name)
  if (m) return { show: tidy(m[1]) || undefined, season: +m[2], episode: +m[3], title: cleanEpTitle(m[4]) }
  // Daily shows: "Show 2024-03-05"
  m = /^(.*?)[\s._-]+((?:19|20)\d{2})[.-](\d{2})[.-](\d{2})(.*)$/.exec(name)
  if (m) {
    return {
      show: tidy(m[1]) || undefined,
      season: +m[2],
      episode: +(m[3] + m[4]),
      date: `${m[2]}-${m[3]}-${m[4]}`,
      title: cleanEpTitle(m[5]),
    }
  }
  const sm = seasonFolder
    ? /^(?:season|series|saison|staffel|s)[\s._-]*(\d{1,3})$/i.exec(seasonFolder.trim())
      ?? (/^specials?$/i.test(seasonFolder.trim()) ? ['', '0'] : null)
    : null
  if (sm) {
    const e = /^(?:e|ep|episode)?[\s._-]*(\d{1,4})\b(.*)$/i.exec(name)
    if (e) return { season: +sm[1], episode: +e[1], title: cleanEpTitle(e[2]) }
  }
  // "Part 2", "Episode 5"
  m = /^(.*?)[\s._-]+(?:episode|ep|part|pt)[\s._-]*(\d{1,3})(.*)$/i.exec(name)
  if (m) return { show: tidy(m[1]) || undefined, season: 1, episode: +m[2], title: cleanEpTitle(m[3]) }
  return null
}

function cleanEpTitle (rest: string | undefined) {
  if (!rest) return undefined
  const t = tidy(rest.replace(JUNK, '')).replace(/^[\s\-–:.]+/, '').trim()
  return t || undefined
}

/** For a file inside a TV library: the show folder (first folder under the library root) */
export function showFolderOf (rel: string): string | null {
  const parts = rel.split(/[\\/]/)
  return parts.length > 1 ? parts[0] : null
}

export const seasonFolderOf = (rel: string) => { const d = basename(dirname(rel)); return d === '.' ? undefined : d }

/** Very small .nfo (Kodi XML) reader */
export function readNfo (xml: string) {
  const tag = (t: string) => {
    const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i').exec(xml)
    return m ? decode(m[1].trim()) : undefined
  }
  const uid = /<uniqueid[^>]*type="tmdb"[^>]*>(\d+)</i.exec(xml)?.[1] ?? tag('tmdbid')
  return {
    title: tag('title'), year: tag('year') ?? tag('premiered')?.slice(0, 4), plot: tag('plot') ?? tag('outline'),
    tmdbId: uid ? Number(uid) : undefined, rating: Number(tag('rating')) || undefined, genre: tag('genre'),
    aired: tag('aired'), season: Number(tag('season')) || undefined, episode: Number(tag('episode')) || undefined,
  }
}
const decode = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")

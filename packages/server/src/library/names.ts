// Making sense of media file names, the way Plex/Jellyfin/Kodi users name them:
//   Movies/The Matrix (1999)/The Matrix (1999).mkv
//   Movies/The.Matrix.1999.1080p.BluRay.x264.mkv
//   TV/Show Name (2005)/Season 01/Show Name - S01E02 - Episode Title.mkv
//   TV/Show.Name.S01E02E03.720p.mkv   ·   Show 1x02.avi   ·   Season 2/05 - Title.mkv

import { basename, extname } from 'node:path'
import { lastEpisode } from '@broadcastr/core/lib/episodeNumbers'

export const VIDEO_EXT = new Set([
  'mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'webm', 'flv', 'ogv', 'vob',
  'divx', '3gp',
])
export const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp']

/**
 * Raised whenever the names below are read differently: every library then reads its names once more, without looking
 * into the files again (library.ts), and what is known of a title goes with it (carry.ts).
 */
export const READ_BY = 3

/** Folders nothing in is ever part of a library: what was deleted, and what a system keeps for itself */
export const NOT_OURS = /^(#recycle|\$recycle\.bin|system volume information|lost\+found)$/i

/** Plainly about the file: the name ends before the first of these… */
const SURE = '(?:2160p|1080[pi]|720p|576p|480p|4k|uhd|hdr(?:10\\+?)?|dolby ?vision|web-?dl|web-?rip|bluray|blu-ray|bd-?rip'
  + '|br-?rip|remux|dvd-?rip|dvd|hdtv|pdtv|[xh][. ]?26[45]|hevc|avc|xvid|divx|aac|ac3|eac3|dts(?:-hd)?|truehd|atmos'
  + '|ddp?5[. ]1|10bit|8bit)'
/** …and these are words of a title as well ("Web of Lies", "Internal Affairs"): only right before one of those */
const MAYBE = '(?:web|dv|ac|[57][. ]1|proper|repack|extended|unrated|remastered|imax|limited|internal|multi|subbed|dubbed)'
const JUNK = new RegExp(`(?:^|[\\s._([-]+)(?:${MAYBE}[\\s._)\\]-]+)*${SURE}(?![\\p{L}\\p{N}]).*$`, 'iu')
/** …or shouted at the end of a name that isn't shouted itself: "The.Film.EXTENDED" */
const SHOUTED = new RegExp(`(\\p{Ll}.*?)(?:[\\s._-]+${MAYBE.replace('web|dv|ac|', '').toUpperCase()})+$`, 'u')

/** Folders inside a film's or a show's own, for what goes with it (the names Plex and Jellyfin look for) */
const EXTRAS = /^(samples?|trailers?|featurettes?|extras?|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes)$/i
const EXTRAS_INSIDE = /^(interviews?|shorts?|backdrops|theme-music)$/i
/** …and those that may as well be somebody's own way of sorting: only right inside a title's folder */
const EXTRAS_OF_TITLE = /^(scenes?|clips?|others?)$/i
const HAS_YEAR = /(?<!\d)(19|20)\d{2}(?!\d)/

/**
 * Is this a sample, a trailer or an extra, and not a film or an episode? `path`: below the library's folder.
 * Only whole folder names and endings count: "The Big Short" and "Trailer Park Boys" have the words in them too.
 */
export function isSample (path: string, tv = false): boolean {
  const folders = path.split(/[\\/]/)
  const name = folders.pop()!.replace(/\.[a-z0-9]{2,4}$/i, '')
  // (the first folder of a TV library is a show, and there is one called "Extras")
  if (folders.some((f, i) => i === 0 ? !tv && EXTRAS.test(f) : EXTRAS.test(f) || EXTRAS_INSIDE.test(f))) return true
  const inTitle = (i: number) => i > 0 && (tv ? !folders.some((f, k) => k > i && seasonNamed(f) !== undefined)
    : HAS_YEAR.test(folders[i - 1]))
  if (folders.some((f, i) => EXTRAS_OF_TITLE.test(f) && inTitle(i))) return true
  if (/^(sample|trailer)\d*$|^sample-|[._-]sample$|\b(19|20)\d{2}\b.* sample$|[._-]trailer\d*$/i.test(name)) return true
  const kind = /^(.*)-(featurette|behindthescenes|deleted(?:scene)?|extra|interview|short|(scene|clip|other))s?$/i.exec(name)
  if (!kind || parseEpisodeName(path)) return false
  // ("Crime-Scene" is a title: these three only count after the name of the film itself)
  return !kind[3] || HAS_YEAR.test(kind[1]) || kind[1].toLowerCase() === folders[folders.length - 1]?.toLowerCase()
}

function tidy (s: string) {
  // ("[REC]" is a film)
  return s.replace(/[._]+/g, ' ').replace(/\s*\[(?!rec\])[^\]]*\]\s*/gi, ' ').replace(/\s*[-([{]+\s*$/, '')
    .replace(/\s+/g, ' ').trim()
}
/** Two names that say the same, however they are written */
const plain = (s: string | undefined) => tidy(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const same = (a: string | undefined, b: string | undefined) => !!plain(a) && plain(a) === plain(b)

/** A name without the ending of a video. (Of a folder nothing is taken: "The.Wire" ends in no such thing.) */
const noEnding = (name: string) => {
  const end = extname(name)
  return VIDEO_EXT.has(end.slice(1).toLowerCase()) ? name.slice(0, -end.length) : name
}

/**
 * "The.Matrix.1999.1080p.BluRay" → { title: "The Matrix", year: "1999" }. A title may have a year in it: the one in
 * brackets is when it was made, else the last that has been, before what is said about the file.
 */
export function parseMovieName (name: string): { title: string, year?: string } {
  // (first what other programs write for themselves: "{tmdb-603}", "{edition-Extended}")
  const s = noEnding(name).replace(/\s*\{[a-z]+-[^}]*\}/gi, '')
  const inBrackets = [...s.matchAll(/[([]\s*((?:19|20)\d{2})(?:\s*[-–]\s*(?:(?:19|20)\d{2})?)?\s*[)\]]/g)]
  const last = inBrackets.pop()
  if (last) {
    const before = tidy(s.slice(0, last.index))
    if (before) return { title: before, year: last[1] }
    // "[2010] Inception"
    const after = cut(s.slice(last.index! + last[0].length))
    if (after) return { title: after, year: last[1] }
  }
  const about = JUNK.exec(s)?.index ?? s.length
  const newest = new Date().getFullYear() + 1
  const year = [...s.slice(0, about).matchAll(/(?<=[\s._([-])(?<!\d{4}[-–])((?:19|20)\d{2})(?=[\s._)\]-]|$)/g)]
    .filter((m) => Number(m[1]) <= newest && tidy(s.slice(0, m.index))).pop()
  if (year) return { title: tidy(s.slice(0, year.index)), year: year[1] }
  return { title: cut(s) || tidy(s) || name }
}

/** Without what is said about the file */
const cut = (s: string) => tidy(tidy(s.replace(JUNK, '')).replace(SHOUTED, '$1'))

/** Is this no more than a year, or some years: a way of sorting films, and no film's own folder? */
const isYears = (folder: string) => /^\W*(19|20)\d{2}s?(\W+((19|20)\d{2})?)?$/.test(folder)
const SOME_YEARS = /(?<!\d)(19|20)\d{2}\s*[-–]\s*(19|20)\d{2}(?!\d)/

/**
 * What a film is called, by its file and the folder that is in ('' for the library's own). A folder with a year is
 * usually the cleanest name, unless it holds several films. `beside`: the other videos in it.
 */
export function movieNameOf (folder: string, file: string, beside: string[] = []): { title: string, year?: string } {
  const own = parseMovieName(file)
  if (!folder || !HAS_YEAR.test(folder) || isYears(folder) || SOME_YEARS.test(folder)) return own
  const its = parseMovieName(folder)
  if (!its.year || !own.year || same(own.title, its.title)) return its
  if (Math.abs(Number(own.year) - Number(its.year)) > 1) return own
  // Another title and the same year: a translation, or a folder like "Best of 2010"
  const others = beside.map(parseMovieName).filter((x) => x.year && !same(x.title, own.title))
  return others.length ? own : its
}

/** Folders of a disc copied whole: what is in them are pieces with numbers for names */
const DISC = /^(.*?)[\\/]?(?:BDMV[\\/]STREAM|VIDEO_TS)[\\/][^\\/]+$/i
/** The folder a copied disc is in, below the library's ('' for that itself); undefined: no piece of a disc */
export const discOf = (rel: string) => DISC.exec(rel)?.[1]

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

/** "Season 02", "Staffel 2", "S2", "Season 02 (2009)", "Season 2003", "Specials": which season a folder is */
function seasonNamed (folder: string): number | undefined {
  const m = /^(?:season|series|saison|staffel|temporada|stagione|seizoen|s)[\s._-]*(\d{1,4})(?:\s*\((?:19|20)\d{2}\))?$/i
    .exec(folder.trim())
  return m ? +m[1] : /^specials?$/i.test(folder.trim()) ? 0 : undefined
}
/** "Show.S02.1080p.WEB-DL", "Show S02E03", "Show (Season 2)": a folder with one season, or one episode, of a show */
const PACK = /^(.+?)[\s._([-]+(?:s(\d{1,4})(?:[\s._-]*e\d{1,4})?|(?:season|saison|staffel)[\s._-]*(\d{1,4}))(?![\p{L}\p{N}])/iu

const foldersOf = (rel: string) => rel.split(/[\\/]/).slice(0, -1)

/** The season a file's folders say it is in: the nearest that says so */
export function seasonOf (rel: string): number | undefined {
  for (const f of foldersOf(rel).reverse()) {
    const pack = PACK.exec(f)
    const n = seasonNamed(f) ?? (pack ? +(pack[2] ?? pack[3]) : undefined)
    if (n !== undefined) return n
  }
  return undefined
}

/** Episode numbers from a file's name, and from its folders when that has only a number. `file`: below the library's */
export function parseEpisodeName (file: string): EpisodeName | null {
  const name = basename(file, extname(file)).replace(/^\s*(\[[^\]]*\]\s*)+(?=\S)/, '')
  const season = seasonOf(file)
  // (`more`: what may be the number of another episode in it, and is part of the title when it isn't)
  const found = (show: string, of: number | string, episode: string, rest: string, more = ''): EpisodeName => {
    const episodeEnd = lastEpisode(+episode, more)
    return {
      show: tidy(show) || undefined, season: +of, episode: +episode, episodeEnd,
      title: cleanEpTitle(episodeEnd ? rest : more + rest),
    }
  }
  // (a number with a p or an i behind it is no second episode: "S01E02-1080p")
  let m = new RegExp('^(.*?)[\\s._-]*s(\\d{1,4})[\\s._-]*e(\\d{1,4})'
    + '((?:[\\s._-]*(?:(?:s\\2[\\s._-]*)?e|-)\\d{1,4}(?!\\d|[pi]\\b))*)(.*)$', 'i').exec(name)
  if (m) return found(m[1], m[2], m[3], m[5], m[4])
  m = /^(.*?)[\s._-]*\bseason[\s._-]*(\d{1,4})[\s._-]*(?:episode|ep|e)[\s._-]*(\d{1,4})(.*)$/i.exec(name)
  if (m) return found(m[1], m[2], m[3], m[4])
  m = /^(.*?)[\s._-]+(\d{1,2})x(\d{1,3})(-(?:\2x)?\d{1,3}(?!\d|[pix]\b))?(.*)$/i.exec(name)
  if (m) return found(m[1], m[2], m[3], m[5], m[4]?.replace(/\d+x/i, 'e'))
  // (without the show's name it is a season and an episode only in a folder: "Friends/2x05.mkv")
  m = foldersOf(file).length ? /^(\d{1,2})x(\d{2,3})(?!\d)(.*)$/i.exec(name) : null
  if (m) return found('', m[1], m[2], m[3])
  // Daily shows: "Show 2024-03-05"
  m = /^(.*?)[\s._-]+((?:19|20)\d{2})[\s.-](0\d|1[0-2])[\s.-]([0-2]\d|3[01])(?!\d)(.*)$/.exec(name)
  if (m) return { ...found(m[1], m[2], m[3] + m[4], m[5]), date: `${m[2]}-${m[3]}-${m[4]}` }
  const isShow = (s: string) => foldersOf(file).some((f) => same(PACK.exec(f)?.[1] ?? f, s))
  // "[Group] Show - 12 (1080p)", "Show - 05 - Title": counted through, or within the season the folder is
  m = /^(.*\S)[\s._]+-[\s._]+(\d{1,4})(?:v\d)?(?=[\s._]*$|[\s._]*[[(]|[\s._]+-[\s._])(.*)$/i.exec(name)
  if (m && !/^(19|20)\d{2}$/.test(m[2]) && (!/^\d+$/.test(m[1]) || isShow(m[1]))) {
    return found(m[1], season ?? 1, m[2], m[3])
  }
  if (season !== undefined) {
    m = /^(?:e|ep|episode)?[\s._-]*(\d{1,4})\b(.*)$/i.exec(name)
    if (m) return found('', season, m[1], m[2])
  }
  // "Part 2", "Episode 5", "E05"
  m = /^(.*?)[\s._-]+(?:(?:episode|ep|part|pt)[\s._-]*(\d{1,3})|e(\d{1,4}))(?!\d)(.*)$/i.exec(name)
  if (m) return found(m[1], season ?? 1, m[2] ?? m[3], m[4])
  // "Naruto/Naruto 101"
  m = /^(.*\D)[\s._]+(\d{1,4})$/.exec(name)
  if (m && isShow(m[1])) return found(m[1], season ?? 1, m[2], '')
  return null
}

function cleanEpTitle (rest: string) {
  return cut(rest).replace(/^[\s\-–:.]+/, '').trim() || undefined
}

/**
 * Which show a file in a TV library is of. `key` is what tells it from others there: the way to its folder. A show may
 * be in folders of somebody's own ("Kids/Bluey/Season 1"), and its seasons in one folder each ("Show.S01.1080p").
 * `root`: the library's folder, a show itself when the seasons are right in it. `depth`: the show's own folder, by how
 * many of the file's folders lead to it.
 */
export function showOf (rel: string, root: string): { key: string, name: string, depth: number } {
  const folders = foldersOf(rel)
  const says = parseEpisodeName(rel)?.show
  const own = (name: string) => ({ key: name, name, depth: 0 })
  if (!folders.length) return own(says ?? basename(rel, extname(rel)))
  const at = folders.findIndex((f) => seasonNamed(f) !== undefined)
  if (at === 0 && seasonNamed(folders[0])) return own(says ?? (basename(root) || folders[0]))
  // (a folder between that is only "1080p" or "Complete", or files that go by the first folder's name: that one it is)
  const inner = at > 1 ? folders[at - 1] : ''
  const isInner = !!inner && !!tidy(inner.replace(JUNK, '')) && !/^complete\b/i.test(inner)
    && !(same(says, folders[0]) && !same(says, inner))
  const way = isInner ? folders.slice(0, at) : folders.slice(0, 1)
  const last = way.pop()!
  const pack = PACK.exec(last)
  const name = pack && tidy(pack[1]) ? tidy(pack[1]) : last
  return { key: [...way, name].join('/'), name, depth: way.length + 1 }
}

/** Very small .nfo (Kodi XML) reader */
export function readNfo (whole: string) {
  const xml = whole.slice(0, 200_000)
  const tag = (t: string) => {
    // (its end is looked for once, and a tag is only so long: a file full of beginnings held the server up)
    const from = new RegExp(`<${t}(?:\\s[^>]{0,300})?>`, 'i').exec(xml)
    if (!from) return undefined
    const rest = xml.slice(from.index + from[0].length)
    const end = rest.search(new RegExp(`</${t}>`, 'i'))
    return end < 0 ? undefined : decode(rest.slice(0, end).trim())
  }
  const uid = /<uniqueid[^>]{0,200}type="tmdb"[^>]{0,200}>(\d+)</i.exec(xml)?.[1] ?? tag('tmdbid')
  // (0 is a number too: a special's season)
  const num = (t: string) => { const v = tag(t); return v && /^\d+$/.test(v) ? Number(v) : undefined }
  // Kodi has several now, of which one is the one to show
  const ratings = tag('ratings')
  const rating = ratings
    ? (/<rating[^>]*default="true"[^>]*>[\s\S]*?<value>([^<]*)/i.exec(ratings) ?? /<value>([^<]*)/i.exec(ratings))?.[1]
    : tag('rating')
  return {
    title: tag('title'), year: tag('year') ?? tag('premiered')?.slice(0, 4), plot: tag('plot') ?? tag('outline'),
    tmdbId: uid ? Number(uid) : undefined, rating: Number(rating) || undefined, genre: tag('genre'),
    aired: tag('aired'), season: num('season'), episode: num('episode'),
  }
}
const NAMED: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
/** (all in one go, or "&amp;lt;" would be undone twice) */
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(?:(lt|gt|quot|apos|amp)|#(\d+)|#x([\da-f]+));/gi,
  (all, text?: string, name?: string, dec?: string, hex?: string) => {
    if (text !== undefined) return text
    if (name) return NAMED[name.toLowerCase()]
    const code = dec ? Number(dec) : parseInt(hex!, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

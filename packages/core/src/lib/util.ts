// Small helpers shared across the app.

import { lastEpisode } from './episodeNumbers'

/** Fast 53-bit string hash (cyrb53), base36. Stable ids from URLs/names. */
export function hash (str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** Content that is yours (a library folder or your own media server) rather than an IPTV provider's */
export const isOwnSource = (sourceId: string | undefined) =>
  !!sourceId && (sourceId.startsWith('lib:') || sourceId.startsWith('srv:'))

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

export const HOUR = 3600_000
export const DAY = 86400_000
export const MINUTE = 60_000

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

// One formatter for the life of the page: toLocaleTimeString builds a new one on every call, which
// is slow enough to show when the guide draws several hundred programme times at once
let timeFormat: Intl.DateTimeFormat | undefined
export function fmtTime (ms: number) {
  timeFormat ??= new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' })
  return timeFormat.format(ms)
}

export function fmtDuration (sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return '--:--'
  sec = Math.floor(sec)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0')
}

export function fmtBytes (n: number) {
  if (!n) return '0 B'
  const i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)))
  return +(n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export const errMsg = (e: unknown) => e instanceof Error ? e.message : String(e)

/** Episode pattern: "Show Name S01E02", "Show Name S01 E02", "Show S01E02E03", "Show S01E02-E03", "Show 1x02" (and
 * a season that is a year: "Show S2003E01") */
const EP_RE = new RegExp('^(.*?)[\\s._\\-–|:]*(?:S(\\d{1,4})\\s*[._-]?\\s*E(\\d{1,4})((?:\\s*[-–]?\\s*E\\d{1,4}(?!\\d))*)'
  + '|(\\d{1,2})x(\\d{1,3}))\\b\\s*[-–:.]?\\s*(.*)$', 'i')
/** The same in words, as providers elsewhere say it: "Season 1 Episode 2", "S01 EP02", "Staffel 1 Folge 2", "T1 E2" */
const SEASON = '(?:season|saison|staffel|temporada|temp|stagione|sezon|seizoen|s[äæeé]song?|kausi|sezona|sezonul|сезон'
  + '|الموسم|s|t)'
const EPISODE = '(?:episodes?|[ée]pisode|episodio|epis[óo]dio|episodul|eps?|e|folge|cap[íi]tulo|cap|aflevering|afl|odcinek'
  + '|odc|b[öo]l[üu]m|avsnitt|afsnit|jakso|epizoda|серия|выпуск|الحلقة|حلقة)'
const IN_WORDS = new RegExp(`^(.*?[^\\p{L}\\p{N}])${SEASON}[\\s.:]*(\\d{1,4})[\\s,.:;_|/–-]*${EPISODE}[\\s.:#]*(\\d{1,4})`
  + '(?![\\p{L}\\p{N}])(.*)$', 'iu')
/** "1. Sezon 2. Bölüm", "1 сезон 2 серия" */
const COUNTED = new RegExp('^(.*?[^\\p{L}\\p{N}])(\\d{1,3})\\.?\\s*(?:sezon|сезон|staffel|évad)[\\s,.:-]*(\\d{1,4})\\.?\\s*'
  + '(?:b[öo]l[üu]m|серия|folge|odcinek|rész)(?![\\p{L}\\p{N}])(.*)$', 'iu')
/** An episode without a season: "Show E12", "Show Folge 12". A film may be called that too ("Episode 4") */
const ALONE = new RegExp(`^(.*?[^\\p{L}\\p{N}])${EPISODE}[\\s.:#]*(\\d{1,4})(?![\\p{L}\\p{N}])(.*)$`, 'iu')
/** Without the marks between a show's name and its number: "Show [1x02]", "Show - " */
const showName = (s: string) => s.replace(/[\s._\-–|:,([{]+$/, '').trim()
const afterIt = (s: string) => s.replace(/^[\s._\-–|:,)\]}]+/, '').trim()

export function parseEpisodeTitle (title: string):
  { show: string, season: number, episode: number, last?: number, rest: string } | null {
  const m = EP_RE.exec(title)
  if (!m || !showName(m[1])) {
    const w = IN_WORDS.exec(title) ?? COUNTED.exec(title)
    if (!w || !showName(w[1])) return null
    return { show: showName(w[1]), season: +w[2], episode: +w[3], rest: afterIt(w[4]) }
  }
  return {
    show: showName(m[1]) || m[1].trim(),
    season: +(m[2] ?? m[5]),
    episode: +(m[3] ?? m[6]),
    last: lastEpisode(+m[3], m[4]),
    rest: afterIt(m[7] || ''),
  }
}

/** The number of what is known to be an episode, whose name may leave out the season */
export function episodeAlone (title: string): ReturnType<typeof parseEpisodeTitle> {
  const m = ALONE.exec(title)
  return m && showName(m[1]) ? { show: showName(m[1]), season: 1, episode: +m[2], rest: afterIt(m[3]) } : null
}

export function fileExt (url: string) {
  try { url = new URL(url).pathname } catch { url = url.split(/[?#]/)[0] }
  return /\.([a-z0-9]{2,5})$/i.exec(url)?.[1]?.toLowerCase() ?? ''
}

/** "Today", "Tomorrow", "Friday, Mar 6" */
export function dayLabel (ms: number, now: number) {
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  // (rounded: a day is 23 or 25 hours long when the clocks change)
  const days = Math.round((midnight(ms) - midnight(now)) / DAY)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  return new Date(ms).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
}

/** "in 2 h 5 min", "tomorrow" */
export function untilLabel (start: number, now: number) {
  const mins = Math.round((start - now) / 60000)
  if (mins <= 0) return 'now'
  if (mins < 60) return `in ${mins} min`
  const h = Math.floor(mins / 60)
  if (h < 24) return `in ${h} h${mins % 60 ? ` ${mins % 60} min` : ''}`
  const days = Math.round(h / 24)
  return days === 1 ? 'tomorrow' : `in ${days} days`
}

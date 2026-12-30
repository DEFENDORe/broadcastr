// Groups copies of the same movie or show ("The Batman (2022)", "|EN| The Batman (2022) 4K",
// "The Batman [MULTI-SUB]") into one card, and finds every version in the library for the detail page.

import type { Movie, Series } from '../types'
import { qualityOf, type QualityPref } from './variants'
import { isOwnSource } from './util'
import { leadTag, tagWords, withoutBrackets } from './leadTag'

/**
 * A year in brackets of any kind is one: "Film [2024]", "Film {2024}". And a name written as files are,
 * "The.Film.2024.1080p.WEB-DL.x264-GROUP", is "The Film (2024)": after the year only the copy is described.
 */
function readable (n: string): string {
  const s = /[[{]\s*(?:19|20)\d\d\s*[\]}]/.test(n) ? n.replace(/[[{]\s*((?:19|20)\d\d)\s*[\]}]/g, '($1)') : n
  if (/\s/.test(s.trim()) || !/[._]/.test(s)) return s
  const m = /^(.+?)[._]\(?((?:19|20)\d\d)\)?(?:[._](.*))?$/.exec(s)
  if (m) {
    const words = `${m[1].replace(/[._]+/g, ' ')} (${m[2]})`
    const q = qualityOf(m[3] ?? '').label
    return q === 'Default' ? words : `${words} ${q}`
  }
  return /[._](?:2160p|1080p|720p|480p)(?:[._]|$)/i.test(s)
    ? s.replace(/[._](?:2160p|1080p|720p|480p)(?:[._].*)?$/i, '').replace(/[._]+/g, ' ') : s
}
const stripLead = (n: string) => { const r = readable(n); return r.slice(leadTag(r).length) }

/**
 * The year a title ends with, if it is one: a film from 2049 is called that ("Blade Runner 2049"). In brackets it is
 * always when it was made.
 */
export const isPlainYear = (year: string | undefined) => !!year && Number(year) <= new Date().getFullYear() + 1

export interface VodKey { title: string, year?: string }

/** Normalised title (+ year when present) that copies of the same movie/show share. */
const keyCache = new Map<string, VodKey>()
/** Cached: the clean-up below is a dozen regexes, and lists run to 100k+ titles */
export function vodKey (name: string, year?: string): VodKey {
  const ck = year ? name + '\u0000' + year : name
  let k = keyCache.get(ck)
  if (!k) {
    if (keyCache.size > 400000) keyCache.clear()
    k = computeKey(name, year)
    keyCache.set(ck, k)
  }
  return k
}

function computeKey (name: string, year?: string): VodKey {
  let t = name.normalize('NFKD').replace(/[̀-ͯ]/g, '')
  t = stripLead(t)
  // Quality/extras first, so a year followed by "FHD" is still found at the end
  t = withoutBrackets(t) // [MULTI-SUB], [4K]
    .replace(/\((?!\s*(?:19|20)\d{2}\s*\))[^)]*\)/g, ' ') // (Dubbed), (4K) but not (2022)
    .replace(
      /\b(4k|8k|uhd|fhd|hdr10|hdr|hd|sd|dv|dolby ?vision|hevc|h\.?26[45]|x26[45]|1080p|720p|2160p|480p|web-?dl|webrip|bluray|brrip|remux|multi[- ]?(?:sub|audio)s?|subbed|dubbed|vostfr|extended|director'?s cut|unrated|imax)\b/gi,
      ' '
    )
    .replace(/[\s\-–|:]+$/, '')
  const found = t.match(/[([]\s*((?:19|20)\d{2})\s*[)\]]|\s-\s*((?:19|20)\d{2})\s*$|\s((?:19|20)\d{2})\s*$/)
  const ym = found && (found[1] || isPlainYear(found[2] ?? found[3])) ? found : null
  const y = year || ym?.[1] || ym?.[2] || ym?.[3]
  // The title is what comes before "(1994)"; anything after it is tags or actor names ("… (1994) JIM CARREY")
  if (ym) {
    const after = t.slice(ym.index! + ym[0].length)
    // Text after "(1994)" is dropped when it's tags or shouting actor names ("JIM CARREY", "(US)", "PIXAR"),
    // kept when it's real words ("Boxing (2019) 11 09 Haney vs Santiago" are different events)
    const junk = !/\p{Ll}/u.test(after) || /^\s*[([]/.test(after)
    t = t.slice(0, ym.index) + (junk ? '' : ' ' + after)
  }
  t = t.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // keep letters of every script (Greek, Cyrillic, Arabic…)
    .replace(/^(the|a|an) /, '')
    .replace(/(^| )(1|i|part 1|vol 1)(?= |$)/g, ' ') // "Ace Ventura 1 Pet Detective" = "Ace Ventura: Pet Detective"
    .replace(/\s+/g, ' ')
    .trim()
  return { title: t, year: y }
}

/** Name without language/quality tags, for display: "|EN| Dune Part Two 2024 FHD" → "Dune Part Two 2024" */
export function displayTitle (name: string): string {
  const t = withoutBrackets(stripLead(name))
    // drop "JIM CARREY", "(US)" etc. after the year
    .replace(/(\(\s*(?:19|20)\d{2}\s*\))([^\p{Ll}]*|\s*[([].*)$/u, '$1')
    .replace(/\((?!\s*(?:19|20)\d{2}\s*\))[^)]*\)/g, ' ')
    .replace(
      /\b(4k|8k|uhd|fhd|hdr10|hdr|hd|sd|hevc|h\.?26[45]|x26[45]|1080p|720p|2160p|480p|multi[- ]?(?:sub|audio)s?)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ').replace(/[\s\-–|:]+$/, '').trim()
    // bare trailing year → "(2024)"
    .replace(/\s[-–|]?\s*((?:19|20)\d{2})$/, (all, year) => isPlainYear(year) ? ` (${year})` : all)
  return t || name
}

/** What a title is called where people see it: as TMDB says, else its own name without the tags */
export const titleOf = (x: { name: string, title?: string }) => x.title || displayTitle(x.name)

/** Short label telling versions apart: language tag, quality, extras ("EN · 4K · Multi-sub"). */
export function versionLabel (
  item: Movie | Series,
  others: (Movie | Series)[] = [],
  sourceName?: (id: string) => string | undefined
): string {
  const n = item.name
  const parts: string[] = []
  const lead = leadTag(n)
  if (lead) {
    // (the quality it says is said below)
    const code = tagWords(lead).find((w) => qualityOf(w).label === 'Default')
    if (code) parts.push(code.toUpperCase())
  }
  const q = qualityOf(n)
  if (q.label !== 'Default') parts.push(q.label)
  if (/multi[- ]?sub/i.test(n)) parts.push('Multi-sub')
  else if (/multi[- ]?audio/i.test(n)) parts.push('Multi-audio')
  if (/\bdubbed\b/i.test(n)) parts.push('Dubbed')
  if (/\bextended\b/i.test(n)) parts.push('Extended')
  if ('ext' in item && item.ext && others.some((o) => 'ext' in o && o.ext && o.ext !== item.ext)) {
    parts.push(item.ext.toUpperCase())
  }
  if (others.some((o) => o.sourceId !== item.sourceId)) {
    const src = sourceName?.(item.sourceId)
    if (src) parts.push(src)
  }
  if (!parts.length || others.some((o) => o !== item && versionLabelBase(o) === parts.join(' · '))) {
    parts.push(item.group)
  }
  return parts.join(' · ')
}
const versionLabelBase = (o: Movie | Series) => {
  const q = qualityOf(o.name)
  return q.label !== 'Default' ? q.label : ''
}

const LANG_OF: Record<string, string> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  us: 'en',
  usa: 'en',
  uk: 'en',
  gb: 'en',
  ca: 'en',
  au: 'en',
  nz: 'en',
  ie: 'en',
  fr: 'fr',
  fre: 'fr',
  french: 'fr',
  truefrench: 'fr',
  vff: 'fr',
  vfq: 'fr',
  qc: 'fr',
  german: 'de',
  deutsch: 'de',
  at: 'de',
  spanish: 'es',
  latino: 'es',
  castellano: 'es',
  esp: 'es',
  italian: 'it',
  vf: 'fr',
  vostfr: 'fr',
  es: 'es',
  spa: 'es',
  lat: 'es',
  latam: 'es',
  mx: 'es',
  de: 'de',
  ger: 'de',
  ita: 'it',
  pt: 'pt',
  por: 'pt',
  br: 'pt',
  nl: 'nl',
  ar: 'ar',
  tr: 'tr',
  ru: 'ru',
  pl: 'pl',
  hi: 'hi',
}
let preferredLang = ((globalThis as { navigator?: { language?: string } }).navigator?.language || 'en').slice(
  0,
  2
).toLowerCase()
/** The viewer's language (copies in it are preferred). The server sets it per request. */
export const setPreferredLang = (lang: string) => { preferredLang = (lang || 'en').slice(0, 2).toLowerCase() }
const myLang = () => preferredLang
/** Language of a copy from its leading tag ("EN - ", "|FR|"), if any */
export function langOf (name: string): string | undefined {
  const lead = leadTag(name)
  if (!lead) return undefined
  for (const w of tagWords(lead.toLowerCase()).map((x) => x.toLowerCase())) if (LANG_OF[w]) return LANG_OF[w]
  return undefined
}

const qualityScore = (item: Movie | Series, pref: QualityPref) => {
  const q = qualityOf(item.name)
  const r = pref === 'best' ? q.rank
    : pref === 'low' ? -q.rank
    : ({ 3: 5, 2.5: 4.5, 2: 4, 4: 3, 1: 2 } as Record<number, number>)[q.rank] ?? q.rank
  // Your language first (a French copy in 4K isn't "better" for an English speaker), then quality
  const lang = langOf(item.name)
  const langScore = lang === myLang() ? 20 : lang ? 0 : 10
  const hq = /\bhq\b/i.test(item.name) ? 0.3 : /\blq\b/i.test(item.name) ? -0.5 : 0
  return langScore + r + hq + (item.poster ? 0.05 : 0) + (item.year ? 0.02 : 0)
}

const clusterKey = (title: string, year: string | undefined, clusters: Map<string, { year?: string }[]>) => {
  // Same title: same cluster unless both have years more than a year apart (remakes)
  const list = clusters.get(title) ?? []
  let i = list.findIndex((c) => !c.year || !year || Math.abs(Number(c.year) - Number(year)) <= 1)
  if (i < 0) { list.push({ year }); i = list.length - 1 } else if (!list[i].year && year) list[i].year = year
  clusters.set(title, list)
  return title + '#' + i
}

export type WithVersions<T> = T & { versions?: T[] }

/**
 * Merge copies within a list (kept at the position of the first copy; the preferred copy is shown).
 * Copies are the same title when their names agree, or when TMDB matched them to the same film or
 * show (`tmdbOf`), however differently the playlists name them. One that somebody matched by itself
 * (`aloneOf`) goes by its match only: two films with one name are then two titles.
 */
export function mergeVod<T extends Movie | Series> (
  list: T[],
  pref: QualityPref,
  tmdbOf?: (item: T) => number | undefined,
  aloneOf?: (item: T) => boolean
): WithVersions<T>[] {
  const clusters = new Map<string, { year?: string }[]>()
  const groups = new Map<string, T[]>()
  const order: string[] = []
  // Same TMDB match: the cluster key of the first copy seen with that match
  const byTmdb = new Map<number, string>()
  /** clusters joined because of a shared TMDB match: key → the key it joined */
  const joined = new Map<string, string>()
  const root = (k: string): string => {
    let r = k
    while (joined.has(r)) r = joined.get(r)!
    return r
  }
  for (const it of list) {
    const tm = tmdbOf?.(it)
    let k: string
    if (aloneOf?.(it)) k = tm ? 'tmdb:' + tm : 'id:' + it.id
    else {
      const { title, year } = vodKey(it.name, it.year)
      k = title ? clusterKey(title, year, clusters) : 'id:' + it.id
    }
    if (tm) {
      const seen = byTmdb.get(tm)
      if (!seen) byTmdb.set(tm, root(k))
      else if (root(seen) !== root(k)) {
        // two name-clusters are one title: fold this one into the earlier one
        const into = root(seen), from = root(k)
        const g = groups.get(from)
        if (g) {
          groups.get(into)!.push(...g)
          groups.delete(from)
          order.splice(order.indexOf(from), 1)
        }
        joined.set(from, into)
      }
    }
    k = root(k)
    const g = groups.get(k)
    if (g) g.push(it)
    else { groups.set(k, [it]); order.push(k) }
  }
  return order.map((k) => {
    const g = groups.get(k)!
    if (g.length === 1) return g[0] as WithVersions<T>
    const sorted = sortVersions(g, pref)
    const primary = { ...sorted[0], versions: sorted } as WithVersions<T>
    if (!primary.poster) primary.poster = sorted.find((x) => x.poster)?.poster
    if (!primary.year) primary.year = sorted.find((x) => x.year)?.year
    if (!primary.rating) primary.rating = sorted.find((x) => x.rating)?.rating
    return primary
  })
}

/**
 * Sorts copies best-first for the viewer: your own copy before a provider's (it uses no provider connection),
 * then language, then quality.
 */
export function sortVersions<T extends Movie | Series> (list: T[], pref: QualityPref): T[] {
  const own = (x: T) => (isOwnSource(x.sourceId) ? 1 : 0)
  return [...list].sort((a, b) => own(b) - own(a) || qualityScore(b, pref) - qualityScore(a, pref))
}

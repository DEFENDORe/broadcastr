// Is this film or show of TMDB's the one that a provider calls so? Providers write names in ways nobody searches for
// ("Harry Potter 5 Harry Potter And The Order Of The Phoenix Extended"), so the words are compared, not the text: all
// of the title's must be in the name, and what the name has besides must be explained. When in doubt it is not the
// one: a name that is ugly is better than the name of another film.

import { fold, numeral } from './searchWords'
import { cleanTitle } from './tmdb'

/** What a name may have or leave out without being another title */
const FILLERS = new Set(['the', 'a', 'an', 'and', 'of', 'part', 'pt', 'chapter', 'episode', 'ep', 'vol', 'volume'])
/** Another cut of the same film */
const EDITIONS = new Set([
  'extended', 'remastered', 'uncut', 'unrated', 'theatrical', 'directors', 'cut', 'edition', 'version', 'imax',
])
/** Titles of so many words are still told apart when a name has one more word than they do */
const LONG = 4

export interface Named {
  words: Set<string>
  /** How many there are, those said twice included: "Love Me" isn't "Love Me Love Me" */
  many: number
  year?: number
  /** What comes after a series and its number: "Fast & Furious 8, The Fate Of The Furious" */
  rest?: Named
}

const LETTERS: Record<string, string> = { i: '1', v: '5', x: '10' }

function wordsOf (title: string): string[] {
  const all = fold(title)
    .replace(/\b(part|pt|chapter|episode|ep|vol|volume) ?(\d+)\b/g, '$1 $2')
    // (a letter by itself is a number after one of these, or at the end: "Rocky V")
    .replace(/\b(part|pt|chapter|episode|ep|vol|volume) ([ivx])\b/g, (_, w, n) => `${w} ${LETTERS[n]}`)
    .replace(/ ([vx])$/, (_, n) => ' ' + LETTERS[n])
    .split(' ').filter(Boolean).map(numeral)
  const said = all.filter((w) => !FILLERS.has(w))
  return said.length ? said : all
}

const apart = (title: string, year?: string): Named => {
  const words = wordsOf(title)
  return { words: new Set(words), many: words.length, year: Number(year) || undefined }
}
/** A provider's name, taken apart to be compared */
export function named (name: string, year?: string): Named {
  const { title, year: inName } = cleanTitle(name)
  const rest = /^.{3,}?\s\d{1,2}\s*[,:-]?\s+(.+)$/.exec(title)?.[1]
  return { ...apart(title, year || inName), ...(rest ? { rest: apart(rest, year || inName) } : {}) }
}
/** A title of TMDB's, taken apart to be compared */
export const titled = apart

const isNumber = (w: string) => /^\d+$/.test(w)

/** How well a title fits a name: 0 when it isn't it, and the higher the better among several */
export function fits (kind: 'movie' | 'series', name: Named, title: Named): number {
  const whole = fit(kind, name, title)
  // (what a series is called says little about its films: only with the very year)
  return whole || !name.rest || !name.year || name.year !== title.year ? whole : fit(kind, name.rest, title)
}

function fit (kind: 'movie' | 'series', name: Named, title: Named): number {
  if (!title.words.size || title.many > name.many) return 0
  for (const w of title.words) if (!name.words.has(w)) return 0
  const more = [...name.words].filter((w) => !title.words.has(w) && !EDITIONS.has(w))
  // ("Rocky 1" is Rocky; any other number may be another film of the series)
  const numbers = more.filter((w) => isNumber(w) && w !== '1').length
  const others = more.filter((w) => !isNumber(w)).length
  const years = name.year && title.year ? name.year - title.year : undefined
  if (years === 0) {
    if (others > (title.words.size >= LONG ? 1 : 0)) return 0
    return title.words.size * 4 + 2 - numbers / 10 - others / 2
  }
  if (numbers || others) return 0
  // (a show may have the year of one of its later seasons)
  if (years !== undefined && Math.abs(years) > 1 && !(kind === 'series' && years > 0)) return 0
  return title.words.size * 4 + (years === undefined ? 0 : 1)
}

/** Is a series of films called what was searched for, or does its name begin so? */
export const calledSo = (name: string, query: string) =>
  (wordsOf(name).join(' ') + ' ').startsWith(wordsOf(query).join(' ') + ' ')

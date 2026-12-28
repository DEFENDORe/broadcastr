// Per-user preferences (stored per profile on the server), and what may be kept as one.

import { leagueById } from './sports/espn'

export type QualityPref = 'best' | 'hd' | 'low'

export interface UserPrefs {
  theme: 'dark' | 'light'
  guidePxPerHour: number
  guideRowHeight: number
  hideAdult: boolean
  /** Guide: hide channels that have no guide data */
  hideNoGuide: boolean
  /** Show channels the user hid */
  showHidden: boolean
  /** The Home page: in the menu, and what a TV app opens on */
  showHome: boolean
  /** What is popular and new, of what there is here: Movies and Series browsed as rows of it (else by category only) */
  showPicks: boolean
  /** … and as rows on Home */
  homePicks: boolean
  /** Sports: the Sports tab and its extras in the guide (score badges, games among what is "on now") */
  sportsEnabled: boolean
  /** Sports: leagues to follow (ESPN slugs like "hockey/nhl"), live scores on/off, spoiler-free */
  sportsLeagues: string[]
  /** Default leagues the user has already been given (so new defaults are added once, and removals stick) */
  sportsLeaguesSeen: string[]
  /** Sports: favourite teams, whose games come first (`teamKey` in sports/teams.ts) */
  sportsTeams: string[]
  sportsScores: boolean
  spoilerFree: boolean
  /** Sports: days whose games' scores are hidden ("2026-12-18"), while spoiler-free is off */
  spoilerDays: string[]
  /** Guide: a bar of colour on each programme for the kind of thing it is */
  guideKinds: boolean
  /** Show HD/FHD/SD/backup versions of a channel as one row */
  combineVariants: boolean
  /** Which version plays first: best quality, HD (skip 4K), or lowest (saves data) */
  qualityPref: QualityPref
  /** Two-letter country for "prefer local streams" (or 'auto') */
  homeCountry: string
  /** Server: picture quality to stream at (transcodes when lower than the source) */
  streamQuality: 'original' | '1080p' | '720p' | '480p'
  /** Intros and recaps: a button to skip them, skipped by themselves, or left alone */
  skipIntros: 'button' | 'auto' | 'off'
  /** An episode is over: the next one, asking now and then whether anybody is still there, asking always, or nothing */
  afterEpisode: 'next' | 'check' | 'ask' | 'stop'
  /** Preferred language for picking between copies ("en", "fr" …); '' = the browser's */
  lang: string
  /** The sound track movies and episodes start with ('': the file's first) */
  audioLang: string
  /** Subtitles by themselves: never, when the sound is in another language, or always */
  subtitles: 'off' | 'foreign' | 'on'
  /** The language to read them in ('': the preferred one) */
  subLang: string
  /** How subtitles and captions are drawn: their size, what is behind the words, and their colour */
  subSize: 'small' | 'normal' | 'large' | 'largest'
  subBack: 'none' | 'shade' | 'solid'
  subColour: 'white' | 'yellow'
  /** … and where on the picture they stand */
  subPlace: 'bottom' | 'raised' | 'higher' | 'top'
}

export const DEFAULT_PREFS: UserPrefs = {
  theme: 'dark',
  guidePxPerHour: 320,
  guideRowHeight: 64,
  hideAdult: false,
  hideNoGuide: false,
  showHidden: false,
  showHome: true,
  showPicks: true,
  homePicks: true,
  sportsEnabled: true,
  sportsLeagues: ['hockey/nhl', 'football/nfl', 'basketball/nba', 'baseball/mlb', 'mma/ufc'],
  sportsLeaguesSeen: ['hockey/nhl', 'football/nfl', 'basketball/nba', 'baseball/mlb', 'mma/ufc'],
  sportsTeams: [],
  sportsScores: true,
  spoilerFree: false,
  spoilerDays: [],
  guideKinds: true,
  combineVariants: true,
  qualityPref: 'hd',
  homeCountry: 'auto',
  streamQuality: 'original',
  skipIntros: 'button',
  afterEpisode: 'next',
  lang: '',
  audioLang: '',
  subtitles: 'off',
  subLang: '',
  subSize: 'normal',
  subBack: 'shade',
  subColour: 'white',
  subPlace: 'bottom',
}

type Check<T> = (v: unknown) => T | undefined
const yesNo: Check<boolean> = (v) => (typeof v === 'boolean' ? v : undefined)
const oneOf = <T extends string>(...all: T[]): Check<T> => (v) => all.find((x) => x === v)
const size = (least: number, most: number): Check<number> => (v) =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(most, Math.max(least, Math.round(v))) : undefined)
/** A language's or a country's code, or a word in place of one ('auto') */
const code: Check<string> = (v) => (typeof v === 'string' && /^[\w-]{0,12}$/.test(v) ? v : undefined)
/** (cut from the front: what was added last is what somebody just chose) */
const words = (good: (x: string) => boolean, most: number): Check<string[]> => (v) => (Array.isArray(v)
  ? [...new Set(v.filter((x): x is string => typeof x === 'string' && good(x)))].slice(-most)
  : undefined)
const leagues = words((x) => !!leagueById(x), 100)

/** What each setting may be. Every one has a line here, or a new one could not be saved. */
const CHECKS: { [K in keyof UserPrefs]: Check<UserPrefs[K]> } = {
  theme: oneOf('dark', 'light'),
  guidePxPerHour: size(100, 1500),
  guideRowHeight: size(30, 200),
  hideAdult: yesNo,
  hideNoGuide: yesNo,
  showHidden: yesNo,
  showHome: yesNo,
  showPicks: yesNo,
  homePicks: yesNo,
  sportsEnabled: yesNo,
  sportsLeagues: leagues,
  sportsLeaguesSeen: leagues,
  sportsTeams: words((x) => x.length > 0 && x.length <= 80, 500),
  sportsScores: yesNo,
  spoilerFree: yesNo,
  spoilerDays: words((x) => /^\d{4}-\d\d-\d\d$/.test(x), 100),
  guideKinds: yesNo,
  combineVariants: yesNo,
  qualityPref: oneOf('best', 'hd', 'low'),
  homeCountry: code,
  streamQuality: oneOf('original', '1080p', '720p', '480p'),
  skipIntros: oneOf('button', 'auto', 'off'),
  afterEpisode: oneOf('next', 'check', 'ask', 'stop'),
  lang: code,
  audioLang: code,
  subtitles: oneOf('off', 'foreign', 'on'),
  subLang: code,
  subSize: oneOf('small', 'normal', 'large', 'largest'),
  subBack: oneOf('none', 'shade', 'solid'),
  subColour: oneOf('white', 'yellow'),
  subPlace: oneOf('bottom', 'raised', 'higher', 'top'),
}
export const PREF_KEYS = Object.keys(CHECKS) as (keyof UserPrefs)[]

/**
 * Only the settings there are, each with a value it can have; anything else is left out. (One that was null locked
 * its profile out for good: whatever read the settings failed on it, saving a better one included.)
 */
export function cleanPrefs (from: unknown): Partial<UserPrefs> {
  const out: Record<string, unknown> = {}
  if (!from || typeof from !== 'object') return out
  for (const k of PREF_KEYS) {
    const v = CHECKS[k]((from as Record<string, unknown>)[k])
    if (v !== undefined) out[k] = v
  }
  return out
}

/**
 * Settings that are lists are changed by what was put in and taken out. Sent whole, a device that hadn't heard of
 * the teams added on another one wrote its old list back over them.
 */
export const LIST_PREFS = ['sportsLeagues', 'sportsTeams', 'spoilerDays'] as const
export type ListPref = typeof LIST_PREFS[number]
export interface ListChange { add: string[], remove: string[] }
export type ListChanges = Partial<Record<ListPref, ListChange>>

export const listChange = (before: string[], after: string[]): ListChange => ({
  add: after.filter((x) => !before.includes(x)),
  remove: before.filter((x) => !after.includes(x)),
})
/** `change` comes from a page, so it may be anything */
export function withChange (list: string[], change: unknown): string[] {
  const c = (change && typeof change === 'object' ? change : {}) as { add?: unknown, remove?: unknown }
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const add = strings(c.add)
  const gone = new Set([...strings(c.remove), ...add])
  return [...list.filter((x) => !gone.has(x)), ...add]
}

export interface GroupEntry {
  key: string
  name: string
  count?: number
  icon?: string
  sourceName?: string
  /** Behind the parental PIN */
  locked?: boolean
  /** A section title in the list ("Your library"), not a category */
  heading?: boolean
  /** A provider's group an admin left out of the lineup (only the IPTV Manager is told of those) */
  hidden?: boolean
  /** A heading under the one before it (a provider's groups by their tag): folded away with that one */
  sub?: boolean
}

/** Start of the key of "All from this provider": the source's id follows */
export const ALL_OF = 'all:'
/** Start of the key of a group somebody made themselves: its id follows */
export const MY_GROUP = 'my:'
/** What is popular and new, of what there is here */
export const PICKS = 'picks'
/** … or one of the lists it is made of, or a genre (core/src/lib/discover.ts): `picks:trending`, `picks:genre:28` */
export const isPicks = (key: string) => key === PICKS || key.startsWith(PICKS + ':')

/** A group somebody made themselves; `has`: one of the things asked about is in it */
export interface MyGroup { id: string, name: string, count: number, has?: boolean }
/** … and what is in it, for whoever edits it */
export interface MyGroupItems {
  id: string
  kind: import('./types').ItemKind
  name: string
  items: { id: string, name: string, picture?: string, about?: string }[]
}

const MADE_LISTS = new Set(['fav', 'new', 'recent', 'all', 'continue', PICKS])

/**
 * Is this key one of a source's own categories? The rest of a group list is made up by
 * broadcastr or by the viewer: favourites, recently watched, everything, "All from this provider", somebody's
 * own groups, section titles.
 * Only a real category can be locked or offered to other apps.
 */
export const isCategoryKey = (key: string) =>
  !MADE_LISTS.has(key) && !isPicks(key) && !key.startsWith('h:') && !key.startsWith(ALL_OF) &&
  !key.startsWith(MY_GROUP)

/** Continue-watching rows */
export type ContinueItem =
  | { kind: 'movie', movie: import('./types').Movie, progress: import('./types').Progress, updated: number }
  | {
    kind: 'episode'
    series: import('./types').Series
    episode: import('./types').Episode
    progress?: import('./types').Progress
    next: boolean
    updated: number
  }
  | {
    kind: 'recording'
    recording: import('./types').Recording
    progress: import('./types').Progress
    updated: number
  }

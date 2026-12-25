// Per-user preferences (stored per profile on the server).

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
  lang: '',
  audioLang: '',
  subtitles: 'off',
  subLang: '',
  subSize: 'normal',
  subBack: 'shade',
  subColour: 'white',
  subPlace: 'bottom',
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

// Shared data types. The server keeps these in SQLite and sends them to the clients as JSON.

import type { FilterPrefs } from './lib/contentFilter'

/**
 * 'library' and 'media' are virtual sources the server adds for your media library and your media servers
 * (Plex, Jellyfin, Emby).
 */
export type SourceType = 'xtream' | 'm3u' | 'library' | 'media'
export type ProxyMode = 'auto' | 'always' | 'off'
export type ItemKind = 'live' | 'movie' | 'series'

export interface Source {
  id: string
  name: string
  type: SourceType
  enabled: boolean
  // Xtream
  server?: string
  username?: string
  password?: string
  // M3U
  url?: string
  /** Optional XMLTV guide URL (M3U), or override for Xtream's built-in guide */
  epgUrl?: string
  proxy: ProxyMode
  /** A Plex, Jellyfin or Emby server (type 'media') */
  mediaKind?: 'plex' | 'jellyfin' | 'emby'
  /** Live stream format for Xtream: ts enables timeshift/recording, m3u8 is HLS */
  liveFormat?: 'ts' | 'm3u8'
  lastSync?: number
  /** A list didn't come at the last import (the provider was busy): it is asked for again before long */
  incomplete?: boolean
  /** Its address was chosen outside the home: it is never read from a home address (until it is saved at home) */
  publicOnly?: boolean
  lastEpgSync?: number
  /** How long the last import took (ms) */
  lastImportMs?: number
  status?: string
  counts?: { live: number, movie: number, series: number, programmes?: number }
  /** Smart content filter (languages/regions/groups to keep) */
  filter?: FilterPrefs
  /** Every group seen in the last import (kept or not), for the group manager */
  catalog?: CatalogGroup[]
  /** Items skipped by the filter in the last import */
  skipped?: number
  /** Provider time zone (Xtream server_info.timezone), used for catch-up URLs */
  timezone?: string
  /** Account info from Xtream (expiry, max connections) */
  account?: { expires?: number, maxConnections?: number, activeConnections?: number, status?: string, trial?: boolean }
  /** What the provider has and can do (Xtream), as it said at the last import (core/src/import/offers.ts) */
  offers?: ProviderOffers
  /** How many streams this source's own login allows at once, when set by hand. Undefined: what
   *  the provider reports (Xtream), else one. 0: don't hold anything back. See lib/logins.ts. */
  maxConnections?: number
  /** More logins for the same provider (one that gives a username and password per stream bought).
   *  For a playlist, `username` and `password` above then say which login its addresses carry,
   *  when the playlist's own address doesn't show it. */
  logins?: SourceLogin[]
}

/** What a provider offers. A part that is missing could not be found out, which is not "no". */
export interface ProviderOffers {
  /** All of its channels, and how many have catch-up (and the most days back) and a guide id */
  live?: { channels: number, guide: number, catchup: number, catchupDays: number }
  /** How many there are, or only how many groups they are in (asked for the first is a long wait) */
  movies?: { total?: number, groups: number }
  series?: { total?: number, groups: number }
  /** Live formats it can send: ts, m3u8, rtmp */
  formats?: string[]
}

/** One more login for a source: used for a stream when the logins before it are busy */
export interface SourceLogin {
  username: string
  password: string
  /** Streams this login allows at once, when set by hand (undefined: what the provider reports, else one) */
  maxConnections?: number
  /** What the provider said about this login at the last refresh (Xtream) */
  account?: { status?: string, expires?: number, maxConnections?: number }
  /** Why this login is left unused: the provider refused it at the last refresh */
  problem?: string
}

export interface CatalogGroup {
  name: string
  count: number
  kept: boolean
  /** 'live' | 'movie' | 'series' when known (Xtream), '' for M3U */
  kind?: string
}

export interface Channel {
  id: string
  sourceId: string
  name: string
  group: string
  /**
   * What its provider calls it, where an admin gave it another name: which channels are versions of each other,
   * their quality and their guide go by this one. Ask `givenName`.
   */
  given?: string
  /** Behind the parental PIN */
  locked?: boolean
  logo?: string
  /** tvg-id / epg_channel_id from the provider (lowercased) */
  tvgId?: string
  /** M3U: what a playlist says it is called in guides, where that isn't its name. Stays on the server */
  tvgName?: string
  /**
   * Resolved at load time by the guide matcher (`${epgSourceId}|${channel id}`); not stored. Older rows may
   * carry a legacy value.
   */
  epgKey?: string
  url?: string // M3U
  streamId?: number // Xtream
  num?: number
  archiveDays?: number
  /** M3U catch-up info */
  catchup?: { type: string, days: number, source?: string }
  /** Not stored: said of a version in the player's list of streams. The days of archive it keeps itself … */
  keeps?: number
  /** … and that catch-up is played from it, unless another is asked for */
  keepsFirst?: boolean
  /** Not stored: other quality versions of this channel (this one first) when merged, and this version's label */
  variants?: Channel[]
  quality?: string
}

export interface Movie {
  id: string
  sourceId: string
  name: string
  /** Not stored: what TMDB calls it, when its match is beyond doubt. `name` stays the provider's own (`titleOf`) */
  title?: string
  /** Behind the parental PIN */
  locked?: boolean
  group: string
  poster?: string
  rating?: number
  year?: string
  added?: number
  url?: string // M3U
  streamId?: number // Xtream
  ext?: string
  /** Media library: running time (s) and what's in the file */
  duration?: number
  media?: MediaProbe
  plot?: string
  backdrop?: string
  /** Not stored: other copies of this movie (this one first) when merged. In a list, only the id of each. */
  versions?: Movie[]
}

export interface Series {
  id: string
  sourceId: string
  name: string
  /** Not stored: what TMDB calls it, when its match is beyond doubt. `name` stays the provider's own (`titleOf`) */
  title?: string
  /** Behind the parental PIN */
  locked?: boolean
  group: string
  poster?: string
  plot?: string
  rating?: number
  year?: string
  seriesId?: number // Xtream
  added?: number
  /** Not stored: episodes new to this person, and the latest of them (favourites only) */
  fresh?: { count: number, season: number, episode: number, last?: number }
  /** Not stored: other copies of this show (this one first) when merged */
  versions?: Series[]
}

export interface Episode {
  id: string
  seriesKey: string // Series.id
  season: number
  episode: number
  /** Several in one file ("S01E02-E03"): the number of the last of them */
  last?: number
  title: string
  url?: string // M3U
  streamId?: number // Xtream episode id
  ext?: string
  plot?: string
  duration?: number
  image?: string
  /** Media library: what's in the file */
  media?: MediaProbe
  airDate?: string
}

export interface Group {
  id: string // `${sourceId}:${kind}:${name}`
  sourceId: string
  kind: ItemKind
  name: string
  count: number
  order: number
}

/** A TV guide (XMLTV) source. Several can be active; earlier ones in the list win. */
export interface EpgSource {
  id: string
  name: string
  enabled: boolean
  order: number
  url?: string
  /** Local file kept in the browser so it can be re-read on refresh */
  file?: Blob
  fileName?: string
  /** Guide that comes with a playlist source (Xtream xmltv.php or the M3U's url-tvg) */
  ownerSourceId?: string
  /** Its address was chosen outside the home: it is never read from a home address (until it is saved at home) */
  publicOnly?: boolean
  lastSync?: number
  lastImportMs?: number
  status?: string
  channels?: number
  programmes?: number
  /** Which version of the matching rules it was last read with (MATCHING in epgMatch.ts) */
  matching?: number
  /** Its times are off by so many minutes (a guide made for another time zone): added as it is read */
  shift?: number
}

export interface Programme {
  id?: number
  epgKey: string
  start: number
  stop: number
  title: string
  desc?: string
  sub?: string
  isNew?: boolean
  /** Genre bucket from XMLTV categories/title: sports, movie, news, kids, series, docs, music */
  genre?: string
  /** Raw first category, for display */
  cat?: string
  /** "S2E5" when the guide says */
  ep?: string
  /** Aired before */
  repeat?: boolean
  icon?: string
}

/** Per-channel user choices: hide, custom order, the version that plays first. */
export interface ChannelPref {
  id: string // channel id
  hidden?: boolean
  /** Custom position (used in Favorites) */
  order?: number
  /** Of the versions of its channel (HD, FHD …), this one plays first */
  first?: boolean
}

/** A channel as Settings → Channels lists it: one row with its versions, and what was chosen for it by hand */
export interface ManagedChannel {
  id: string
  name: string
  /** What its provider calls it, where it is shown as something else */
  given?: string
  /** An admin gave it its name (not only shown without its provider's tag) */
  named?: boolean
  /** An admin gave it its picture */
  ownLogo?: boolean
  /** Its guide's times are moved by so many minutes */
  shift?: number
  group: string
  /** Where it comes from, when there is more than one source */
  source?: string
  logo?: string
  /** Its versions' ids, the one that plays first first */
  ids: string[]
  /** Every version of it is hidden */
  hidden: boolean
  /** The guide channel it has, and the guide that is from */
  guide?: { key: string, name: string, source?: string }
  /** How it came by that: matched by broadcastr, chosen by hand, or chosen to have none */
  guideBy: 'auto' | 'hand' | 'none'
  /**
   * Its versions, when there is more than one, as they are told apart ("FHD", "HD Backup"). `part`: in a
   * channel joined by hand, which of the joined channels a version is of.
   */
  versions?: {
    id: string, label: string, name: string, group: string, source?: string, part?: number
    /** Days of archive (catch-up) this version keeps */
    keeps?: number
  }[]
  /** Where more than one version keeps an archive: the one catch-up is played from, and who picked it */
  archive?: string
  archiveBy?: 'auto' | 'hand'
  /** The version somebody chose to play first */
  first?: string
  /** Somebody joined channels to make it */
  joined?: boolean
  /** Somebody took it out of the channel its name puts it in: it is by itself */
  alone?: boolean
  /** … and that channel, with its versions, if it is still there: where it goes when it is put back */
  home?: { ids: string[], name: string }
}
/** Which of them Settings → Channels shows */
export type ManagedFilter = 'all' | 'hidden' | 'guide' | 'version' | 'joined' | 'look'
export interface ManagedChannels {
  rows: ManagedChannel[]
  /** How many there are of each kind, with what was searched for */
  counts: Record<ManagedFilter, number>
  /** How many of them somebody merged or took apart by hand */
  hand: number
}

/** A reminder or scheduled recording for a future programme. */
export interface Schedule {
  id: string
  kind: 'remind' | 'record'
  /** Who set it (reminders are per user; recordings are shared) */
  userId?: string
  /** Created by a series rule */
  ruleId?: string
  sub?: string
  channelId: string
  channelName: string
  title: string
  start: number
  stop: number
  status: 'pending' | 'active' | 'done' | 'missed' | 'failed'
  error?: string
  /** A reminder that has gone to the phone */
  told?: boolean
  /** From one time to another, whatever is on: it follows no programme, and has no extra minutes */
  byTime?: boolean
  /** It has been shown already: saved from the provider's catch-up archive, when there is a stream to spare */
  archive?: boolean
  /** It was to be recorded when it was on, and this is why that came to nothing (or to a part of it) */
  instead?: string
  desc?: string
  /** From the archive: how often it failed, and when to try again */
  tries?: number
  retryAt?: number
  /** From the archive: when it was done, or given up on */
  ended?: number
  /** Not stored: if it gets no stream, it can be had from the archive afterwards (only said of one that clashes) */
  catchup?: boolean
  /** Not stored: how far along saving it is */
  percent?: number
  /** Not stored: other recordings at the same time, more than the provider allows streams for */
  clash?: ClashWith[]
}

/** A recording that is in the way of another */
export interface ClashWith {
  id: string
  title: string
  channelName: string
  start: number
  stop: number
  catchup?: boolean
}

/** What making a recording would run into (POST /api/schedules/check) */
export interface RecordingCheck {
  /** Streams the provider allows at once */
  limit: number
  clashes: ClashWith[]
  /** If it gets no stream, it is saved from the provider's archive afterwards */
  catchup: boolean
  /** Another showing of the same thing that can be recorded */
  later?: { channelId: string, channelName: string, start: number, stop: number, title: string, sub?: string }
  /** What is being watched now and would stop, for a recording that starts now */
  stops?: string
}

export interface Progress {
  itemId: string
  kind: 'movie' | 'episode' | 'recording'
  position: number
  duration: number
  updated: number
  title?: string
  /** Removed from "Continue watching" */
  hidden?: boolean
}

export interface Recording {
  id: string
  title: string
  channelName: string
  channelId: string
  started: number
  ended?: number
  bytes: number
  /** Path relative to the recordings folder (or absolute) */
  file: string
  status: 'recording' | 'done' | 'failed'
  error?: string
  /** Server: the scheduled programme's times and details */
  sub?: string
  desc?: string
  programmeStart?: number
  programmeStop?: number
  scheduleId?: string
  ruleId?: string
  userId?: string
  /** Where the channel was when this was recorded: a lock holds also once the channel is gone */
  sourceId?: string
  group?: string
  /** What the provider called the channel, where an admin had given it another name (the lock goes by this one) */
  given?: string
  /** Seconds of video, once finished */
  duration?: number
  /** Saved afterwards, from the provider's catch-up archive */
  archive?: boolean
  /** Seconds of the booked programme that aren't in it, when that is more than a minute */
  missing?: number
  /** In a list of them: how far whoever asked for it has got */
  progress?: Progress
}

/** "Record every episode of …" */
export interface SeriesRule {
  id: string
  /** Programme title to match (case-insensitive, exact after normalising) */
  title: string
  /** Only on this channel (any channel showing it if unset) */
  channelId?: string
  channelName?: string
  /** Skip repeats: only programmes flagged new in the guide */
  newOnly: boolean
  /** Keep at most this many recordings (oldest deleted first); 0 = keep all */
  keep: number
  /** Only what begins within an hour of this time of day (minutes after midnight, on a clock in `zone`) */
  around?: { at: number, zone: string }
  /** Extra minutes before/after */
  padBefore: number
  padAfter: number
  enabled: boolean
  created: number
  userId?: string
  /** What somebody took off again: that showing is not booked any more, nor (`sub`) the episode at another time */
  skipped?: { id: string, sub?: string }[]
  /** Episodes it has recorded, also those that were deleted since */
  made?: string[]
}

/** What ffprobe found in a file or stream. */
export interface MediaProbe {
  container?: string
  duration?: number
  bitrate?: number
  video?: {
    codec: string, width?: number, height?: number, fps?: number, profile?: string, pixFmt?: string, hdr?: boolean
    /** HDR made the broadcasters' way (HLG) rather than HDR10's (PQ): it is turned into SDR differently */
    hlg?: boolean
    /** Filmed sideways or upside down, as phones do: players turn it. Missing: nobody looked (older versions). */
    turned?: boolean
    /** Made of fields (interlaced), as much of television is. False: whole pictures. Missing: it doesn't say. */
    interlaced?: boolean
  }
  audio?: { codec: string, channels?: number, rate?: number, lang?: string, title?: string, index: number }[]
  subs?: { codec: string, lang?: string, title?: string, index: number, forced?: boolean, text: boolean }[]
}

// ---------------------------------------------------------------- Server-only concepts

export type Role = 'admin' | 'user'

export interface User {
  id: string
  name: string
  role: Role
  /** Profile colour for the avatar */
  color?: string
  /** Kids profile: adult categories hidden, movies and shows limited by rating */
  kids?: boolean
  /** Kids profile: highest age rating shown, 1 all ages … 4 adults (unset = no rating limit) */
  maxRating?: number
  /** Kids profile: show movies and shows that have no rating */
  allowUnrated?: boolean
  created: number
  lastSeen?: number
  hasPassword?: boolean
}

export interface Library {
  id: string
  name: string
  kind: 'movies' | 'tv'
  paths: string[]
  enabled: boolean
  /** Look through the folders by itself when something in them changes (on unless false) */
  watch?: boolean
  lastScan?: number
  status?: string
  counts?: { movies?: number, series?: number, episodes?: number }
}

/** A Plex, Jellyfin or Emby server whose movies and shows are added as your own content. */
export interface MediaServer {
  id: string
  name: string
  type: 'plex' | 'jellyfin' | 'emby'
  /** Address of the server, e.g. http://192.168.1.20:32400 */
  url: string
  /** Chosen by an admin outside the home: asked on the internet only, never on the home network */
  publicOnly?: boolean
  /** Kept on the broadcastr server only; clients see `hasToken` */
  token?: string
  hasToken?: boolean
  /** Jellyfin / Emby: the user whose libraries are read */
  userId?: string
  username?: string
  /** Which of the server's libraries to bring in (empty = all movie and TV libraries) */
  libraries?: string[]
  /** The server's libraries as last seen */
  sections?: { key: string, name: string, kind: 'movies' | 'tv' }[]
  enabled: boolean
  lastSync?: number
  status?: string
  version?: string
  counts?: { movies: number, series: number, episodes: number }
}

/** A live connection the server holds to a provider, shared by everyone watching it. */
export interface TunerInfo {
  id: string
  channelId: string
  channelName: string
  sourceId: string
  profile: string
  viewers: number
  recordings: number
  started: number
  bytes: number
  bitrate: number
  status: 'connecting' | 'live' | 'reconnecting' | 'error' | 'closing'
  error?: string
  audio?: string
  video?: string
  transcoding: boolean
  bufferSeconds: number
}

export type DeviceKind = 'console' | 'tv' | 'desktop' | 'phone' | 'tablet' | 'app'

/** Something people watch on, and how much it was used (the last 30 days, oldest first) */
export interface Device {
  id: string
  name: string
  /** Somebody gave it that name */
  named: boolean
  kind: DeviceKind
  app: string
  os?: string
  version?: string
  model?: string
  screen?: string
  can?: string[]
  ip?: string
  /** It last asked from outside the home, and when it last did */
  outside?: boolean
  outsideAt?: number
  /** Outside, though its address is one of the home's: a device at home that used the outside address, most likely */
  homeIp?: boolean
  userName?: string
  userColor?: string
  first: number
  seen: number
  online: boolean
  /** The one that is asking */
  current: boolean
  now: { title: string, how: string }[]
  /** Bytes a second, just now */
  rate: number
  days: { day: number, seconds: number, bytes: number }[]
  byKind: Record<'live' | 'movie' | 'series' | 'other', number>
  plays: number
  /** Playback problems in the last seven days, and the latest of them */
  problems: number
  lastProblems: { at: number, title: string, what: string }[]
  recent: { title: string, sub?: string, started: number, seconds: number }[]
}

/** Why a sign-in was turned down */
export type SignInWhy =
  /** A wrong password, or a name nobody has */
  | 'wrong'
  /** The address had too many wrong ones, and waits */
  | 'locked'
  /** The profile is closed to new browsers for a while: many addresses were guessing at it */
  | 'closed'
  /** A profile without a password, from where it only opens with one */
  | 'no_password'
  | 'wrong_pin'
  /** An app (an IPTV player) with a username and password that aren't a profile's */
  | 'app'

/** A sign-in or a try at one (Activity → Sign-ins) */
export interface SignIn {
  id: number
  /** The first of them, the last, and how many: the same again within minutes is one line */
  at: number
  last: number
  times: number
  ok: boolean
  why?: SignInWhy
  /** The profile's name; none: a name nobody has */
  profile?: string
  color?: string
  ip: string
  outside: boolean
  /** Outside, though the address is one of the home's: a device at home that used the outside address, most likely */
  homeIp?: boolean
  /** "Firefox on Mac" */
  agent?: string
  /** Somebody had signed in from that browser before */
  known: boolean
}

export interface Play {
  id: string
  kind: 'live' | 'catchup' | 'movie' | 'episode' | 'recording'
  itemId: string
  groupId: string
  title: string
  sub?: string
  image?: string
  started: number
  updated: number
  seconds: number
  /** What it was watched on: "Chrome", "desktop app", "TiviMate", "HDHomeRun client" … */
  client?: string
  /** Everyone's history (admins): whose play this is */
  userId?: string
  userName?: string
  userColor?: string
}

/** A backup of the server's database */
export interface BackupInfo {
  name: string
  made: number
  size: number
  /** By itself at night, by hand, before a new version changed the database, before a restore */
  kind: 'nightly' | 'manual' | 'update' | 'restore'
  /** Made by another broadcastr server */
  other?: boolean
}
export interface BackupStatus {
  list: BackupInfo[]
  folder: string
  busy: boolean
  /** Why the last one failed */
  error: string
  /** Why the last one wasn't copied to the second folder */
  copyError: string
  /** How many recordings a restart would cut off */
  recording?: number
}

export const UNCATEGORIZED = 'Uncategorized'

/** What a phone can be told about (Settings → Notifications) */
export type NotifyKind = 'reminder' | 'failed' | 'recorded' | 'episode' | 'server' | 'update'

export interface NotifyState {
  /** The ntfy topic the phone listens to; undefined while they are off */
  topic?: string
  on: NotifyKind[]
  /** The ones this profile can have */
  kinds: NotifyKind[]
  server: string
  /** Why the last one didn't get out */
  error?: string
}

/** Is there a newer broadcastr? (Settings → Updates) */
export interface UpdateState {
  /** The one that is running */
  version: string
  /** The last one that was published; undefined: none is, or never asked */
  latest?: { version: string, notes: string, url: string, published: number }
  isNew: boolean
  /** When it was last looked up; 0: never */
  checked: number
  error?: string
  how: 'desktop' | 'docker' | 'source'
}

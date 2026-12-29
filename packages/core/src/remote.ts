// One device driving another: a phone as the remote of the TV, and "play this over there".
//
// What the two say to each other, and the check of it. Everything goes through the server, which
// reads each message here before it passes it on: whatever isn't one of these is dropped, so a
// device only ever gets to hear words it knows. Titles are for showing and nothing more; what is to
// be played is named by its id, and the device that plays it asks the server for it like any other.

import type { DeviceKind } from './types'

/** Something to play, by its id */
export interface RemoteItem {
  kind: 'live' | 'movie' | 'episode' | 'recording' | 'catchup'
  id: string
  /** A channel: the group it was picked from, which channel up and down go through */
  group?: string
  /** An episode: its series */
  series?: string
  /** Catch-up: the programme, and where in it to start (wall-clock ms) */
  start?: number
  stop?: number
  from?: number
  title?: string
}

/** The buttons of the remote that move about the pages, as against those of the player */
const REMOTE_KEYS = ['up', 'down', 'left', 'right', 'ok', 'options', 'back', 'search', 'video'] as const
export type RemoteKey = typeof REMOTE_KEYS[number]

export type RemoteCommand =
  /** A button, pressed and let go */
  | { do: 'tap', key: RemoteKey }
  /** A button being held: said again every so often for as long as it is, then 'up' */
  | { do: 'hold' | 'up', key: RemoteKey }
  /** What is being typed, whole. `done`: that is all of it */
  | { do: 'text', text: string, done?: boolean }
  /**
   * To the player. `by`: seconds for skip, a step of 1 or -1 for channel and volume. `to`: the place for seek,
   * 0 or 1 for mute
   */
  | { do: 'player', what: PlayerWord, by?: number, to?: number }
  /** Play this, from `at` (seconds) instead of where it was left */
  | { do: 'play', item: RemoteItem, at?: number }

// (`play` and `pause` say what is wanted. `toggle` is whatever it isn't doing: said by somebody who sees it otherwise,
// it stopped a picture that was to go on.)
const PLAYER_WORDS = [
  'toggle', 'play', 'pause', 'stop', 'skip', 'seek', 'volume', 'mute', 'channel', 'live', 'part',
] as const
export type PlayerWord = typeof PLAYER_WORDS[number]
const STATUSES = ['idle', 'loading', 'playing', 'paused', 'buffering', 'error'] as const

/** What a device tells of its player, for the remotes that drive it */
export interface RemoteState {
  /** What is playing; nothing: only the pages are on screen */
  item?: RemoteItem
  title: string
  sub: string
  status: typeof STATUSES[number]
  live: boolean
  /**
   * Live or still being recorded, and it can be paused and rewound: `position`, `from` and `to` are wall-clock
   * ms, else seconds
   */
  timeshift: boolean
  atLive: boolean
  position: number
  from: number
  to: number
  volume: number
  muted: boolean
  /** The picture fills the screen */
  full: boolean
  /** The page is behind something else, or the app out of sight */
  hidden: boolean
  /** The desktop app with its window closed: it only runs on for the server's sake, and isn't there to be driven */
  closed?: boolean
  /** A button it offers just now: "Skip intro", "Next episode" */
  part?: string
  /** A text box is open there, waiting to be typed in */
  typing?: { label: string, secret: boolean, digits: boolean }
  /**
   * Where the server gives the picture at a moment of what plays (PlayPlan's `stills`), for looking for a place
   * from here; and, where the line reaches back into the archive, from when on there are any (ms)
   */
  stills?: string
  stillsFrom?: number
  /**
   * …or only of these parts of it (seconds, from and to): a provider's film, of which there are pictures as far
   * as it has been read on the device that plays it
   */
  stillsOf?: [number, number][]
}

/** A device that can be driven, as the others see it */
export interface RemoteDevice {
  id: string
  name: string
  kind: DeviceKind
  state: RemoteState | null
  /** How long ago it said so (ms): what plays has gone on since */
  age: number
  /** A Chromecast, or a TV with Google Cast: it shows what it is sent, and has no pages to move about in */
  cast?: true
  /** …on which somebody of another profile is watching */
  busy?: true
}

const word = <T extends string>(x: unknown, from: readonly T[]): T | undefined =>
  from.includes(x as T) ? x as T : undefined
const text = (x: unknown, n: number) => String(x ?? '').replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, n)
const num = (x: unknown, min = -Infinity, max = Infinity) => {
  const n = typeof x === 'number' && Number.isFinite(x) ? x : undefined
  return n === undefined ? undefined : Math.min(max, Math.max(min, n))
}
const object = (x: unknown): Record<string, unknown> => x && typeof x === 'object' ? x as Record<string, unknown> : {}

/** A message as it should be: without the keys that have nothing in them, as they would be after a trip as JSON */
const tidy = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

export function readItem (x: unknown): RemoteItem | null {
  const o = object(x)
  const kind = word(o.kind, ['live', 'movie', 'episode', 'recording', 'catchup'] as const)
  const id = typeof o.id === 'string' && o.id.length <= 400 ? o.id : ''
  if (!kind || !id) return null
  if (kind === 'episode') {
    const series = typeof o.series === 'string' && o.series.length <= 400 ? o.series : ''
    return series ? { kind, id, series } : null
  }
  if (kind === 'live') {
    return tidy({ kind, id, group: typeof o.group === 'string' && o.group.length <= 300 ? o.group : undefined })
  }
  if (kind !== 'catchup') return { kind, id }
  const start = num(o.start, 0)
  const stop = num(o.stop, 0)
  if (start === undefined || stop === undefined || stop <= start) return null
  return { kind, id, start, stop, from: num(o.from, start, stop) ?? start, title: text(o.title, 200) }
}

/** Null: not something a remote says */
export function readCommand (x: unknown): RemoteCommand | null {
  const o = object(x)
  switch (o.do) {
    case 'tap': case 'hold': case 'up': {
      const key = word(o.key, REMOTE_KEYS)
      return key ? { do: o.do, key } : null
    }
    case 'text':
      // (kept as typed: a password may well end in a space)
      return typeof o.text === 'string' && o.text.length <= 500
        ? tidy({ do: 'text' as const, text: o.text, done: o.done === true || undefined })
        : null
    case 'player': {
      const what = word(o.what, PLAYER_WORDS)
      if (!what) return null
      const by = num(o.by, -86400, 86400)
      const to = num(o.to, 0, what === 'mute' ? 1 : Infinity)
      if ((what === 'skip' || what === 'channel' || what === 'volume') && !by) return null
      if ((what === 'seek' || what === 'mute') && to === undefined) return null
      return tidy({ do: 'player' as const, what, by, to })
    }
    case 'play': {
      const item = readItem(o.item)
      return item ? tidy({ do: 'play' as const, item, at: num(o.at, 0) }) : null
    }
    default: return null
  }
}

/** Only an address of this server that gives such pictures: what is said here is fetched by another device */
const STILLS = /^\/api\/[\w%:.|~!'()*/-]+\/still$/
const stillsAt = (x: unknown) =>
  typeof x === 'string' && x.length < 300 && STILLS.test(x) && !x.includes('..') ? x : undefined

/** Stretches of a film in seconds: a few dozen at most, each from a place to a later one */
function stretches (x: unknown): [number, number][] | undefined {
  if (!Array.isArray(x)) return undefined
  const all = x.slice(0, 50).flatMap((r): [number, number][] => {
    const from = Array.isArray(r) ? num(r[0], 0) : undefined
    const to = Array.isArray(r) ? num(r[1], 0) : undefined
    return from !== undefined && to !== undefined && to >= from ? [[from, to]] : []
  })
  return all
}

export function readState (x: unknown): RemoteState {
  const o = object(x)
  const typing = o.typing ? object(o.typing) : null
  return tidy({
    item: readItem(o.item) ?? undefined,
    title: text(o.title, 200),
    sub: text(o.sub, 200),
    status: word(o.status, STATUSES) ?? 'idle',
    live: o.live === true,
    timeshift: o.timeshift === true,
    atLive: o.atLive === true,
    position: num(o.position, 0) ?? 0,
    from: num(o.from, 0) ?? 0,
    to: num(o.to, 0) ?? 0,
    volume: num(o.volume, 0, 1) ?? 1,
    muted: o.muted === true,
    full: o.full === true,
    hidden: o.hidden === true,
    closed: o.closed === true || undefined,
    part: text(o.part, 40) || undefined,
    typing: typing
      ? { label: text(typing.label, 60), secret: typing.secret === true, digits: typing.digits === true }
      : undefined,
    stills: stillsAt(o.stills),
    stillsFrom: num(o.stillsFrom, 0),
    stillsOf: stretches(o.stillsOf),
  })
}

/** Where it is by now, `since` ms after it was said to be at `position` */
export function positionNow (s: Pick<RemoteState, 'status' | 'position' | 'timeshift' | 'to'>, since: number): number {
  if (s.status !== 'playing') return s.position
  if (s.timeshift) return s.position + since
  return s.to ? Math.min(s.to, s.position + since / 1000) : s.position + since / 1000
}

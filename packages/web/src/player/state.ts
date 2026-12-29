// What the player is doing, for everything that shows it. Only the controller changes it.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { Channel, Movie, Episode, Series, Recording, Programme } from '@broadcastr/core/types'
import type { AudioTrackInfo, SubtitleInfo } from '@broadcastr/core/play'
import { createStore, useStore } from '../lib/store'
import type { AudioFixInfo, MediaDetails } from './mediaInfo'

export type PlayItem =
  | { kind: 'live', channel: Channel }
  | { kind: 'movie', movie: Movie }
  | { kind: 'episode', episode: Episode, series: Series }
  | { kind: 'recording', recording: Recording }
  /** A past programme from the provider's archive; `from` = wall-clock start of playback */
  /** `game`: a game's replay, started on the Sports page (its id there) */
  | {
    kind: 'catchup', channel: Channel, programme: Programme, from: number, game?: string
    /** The version of the channel it is played from, when somebody chose one in the player */
    via?: string
  }

export type PlayerMode = 'dock' | 'full' | 'mini'

export interface PlayerState {
  item: PlayItem | null
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error'
  error: string | null
  /** The provider is full: live channels already playing that this player could join instead */
  busy: { channelId: string, name: string, viewers: number, recording: boolean }[]
  engine: string
  /** Dolby/DTS audio found in the stream, and whether it's being converted */
  audio: AudioFixInfo | null
  /** Codecs etc. of what's playing, as far as the player can tell */
  media: MediaDetails | null
  /** The stream's own address (for opening it in another player) */
  url: string
  /** Live with disk buffer (pause/rewind/record available) */
  timeshift: boolean
  live: boolean
  /** VOD: seconds. Live timeshift: wall-clock ms. */
  position: number
  duration: number
  /** Live: oldest rewindable time and live edge (wall-clock ms) */
  bufferStart: number
  liveEdge: number
  atLive: boolean
  muted: boolean
  volume: number
  recording: { id: string, channelId: string, started: number, until: number, title: string } | null
  mode: PlayerMode
  reconnecting: number
  /** The provider says all its streams are in use; the server goes on asking */
  waiting: boolean
  /** Its first picture is on the screen, though it may not move yet */
  pictured?: boolean
  width: number
  height: number
  bitrate: number
  /** Live channels around the current one, for channel up/down */
  lineup: Channel[]
  /** Server: how it's being played (direct / remux / transcode / tuner), and why */
  playMode: string
  reason: string
  quality: string
  audioTracks: AudioTrackInfo[]
  audioTrack: number
  subtitles: SubtitleInfo[]
  subtitle: number
  /** Server: someone (anyone) is recording this channel */
  serverRecordings: { id: string, title: string, started: number, until: number }[]
  /** Where pictures for looking around in it come from (stills.ts); empty: there are none */
  stills: string
  /** …and only of the parts that have played here: a provider's film (player.recovery.seen says which) */
  stillsOfSeen: boolean
  /** Every stream of the channel that plays, as the server last said (streams.ts: ask `streamsOf`) */
  streams: Channel[]
  /** The guide a live channel got while it was playing (channelGuide.ts); null: the one it started with */
  guide: { channelId: string, epgKey?: string } | null
}

export const playerStore = createStore<PlayerState>({
  item: null,
  status: 'idle',
  error: null,
  busy: [],
  engine: '',
  audio: null,
  media: null,
  url: '',
  timeshift: false,
  live: false,
  position: 0,
  duration: 0,
  bufferStart: 0,
  liveEdge: 0,
  atLive: true,
  muted: localStorage.getItem('broadcastr.muted') === '1',
  volume: Number(localStorage.getItem('broadcastr.volume') ?? 1),
  recording: null,
  mode: 'dock',
  reconnecting: 0,
  waiting: false,
  width: 0,
  height: 0,
  bitrate: 0,
  lineup: [],
  playMode: '',
  reason: '',
  quality: '',
  audioTracks: [],
  audioTrack: 0,
  subtitles: [],
  subtitle: -1,
  serverRecordings: [],
  stills: '',
  stillsOfSeen: false,
  streams: [],
  guide: null,
})
export const usePlayer = <S>(sel: (s: PlayerState) => S) => useStore(playerStore, sel)

export const itemId = (item: PlayItem) =>
  item.kind === 'live' || item.kind === 'catchup' ? item.channel.id
    : item.kind === 'movie' ? item.movie.id
    : item.kind === 'episode' ? item.episode.id
    : item.recording.id

/** The same channel, film or programme, wherever in it */
export const sameThing = (a: PlayItem | null, b: PlayItem | null) =>
  !!a && !!b && a.kind === b.kind && itemId(a) === itemId(b)
  && (a.kind !== 'catchup' || b.kind !== 'catchup' || a.programme.start === b.programme.start)

/** A channel: live, or a programme from its archive */
export const isTv = (item: PlayItem | null | undefined) =>
  !!item && (item.kind === 'live' || item.kind === 'catchup')

/** What is being watched, playing or paused: not something that failed, or a film that has run to its end */
export function watching (s: PlayerState): PlayItem | null {
  // (a recording's position is in thousandths, like live TV's: it is measured against its own end)
  const over = !s.live
    && s.duration > 0
    && (s.timeshift ? s.position >= s.liveEdge - 1000 : s.position >= s.duration - 1)
  return s.item && s.status !== 'error' && !over ? s.item : null
}

export function itemTitle (item: PlayItem) {
  if (item.kind === 'live') return item.channel.name
  if (item.kind === 'movie') return displayTitle(item.movie.name)
  if (item.kind === 'episode') {
    return `${displayTitle(item.series.name)} · S${item.episode.season}E${numberOf(item.episode)}`
  }
  if (item.kind === 'catchup') return `${item.programme.title} · ${item.channel.name}`
  return item.recording.title
}

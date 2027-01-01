// How a client should play something: the server decides from what the file contains and what
// the client can decode, and hands back broadcastr URLs (provider logins never reach the client).

import type { MediaProbe } from './types'

/** What the client's video element / MSE can decode */
export interface ClientCaps {
  video: string[]
  audio: string[]
  containers: string[]
  mse: boolean
  /** Prefer mpegts.js for TS (has MSE) */
  ts: boolean
  /** No Media Source Extensions but native HLS (iPhone): the server makes HLS */
  hls?: boolean
  /** An app's own player, not a browser's: Dolby sound in any container, and any of a file's sound tracks */
  own?: boolean
  /** The tallest picture it can show of a kind (lines), where that is known */
  tallest?: Record<string, number>
}

export interface TunerStatus {
  id: string
  channelId: string
  profile: string
  status: 'connecting' | 'live' | 'reconnecting' | 'error' | 'closing'
  error?: string
  /** 'connection_limit' when the provider refused one more stream */
  /** Why, where that matters to the player: 'unreachable' is the network or the provider's server, not the channel */
  errorCode?: string
  /** Not there yet because the provider says all its streams are in use: it is being asked again */
  waiting?: boolean
  start: number
  total: number
  startTime: number
  lastDataAt: number
  bitrate: number
  /** [wall-clock ms, byte offset] samples */
  index: [number, number][]
  discontinuities: number[]
  reconnects: number
  media: {
    videoCodec?: string
    audioCodec?: string
    sourceAudio?: string
    audioTracks?: number
    audioConverted?: boolean
    transcoded?: string
  }
}

export interface AudioTrackInfo { index: number, label: string, codec: string, channels?: number, lang?: string }
export interface SubtitleInfo {
  index: number
  label: string
  lang?: string
  /** Where its text is (WebVTT). None for one that is pictures … */
  url: string
  forced?: boolean
  /** … which is drawn into the picture instead: the film is converted for it (asked for with `burn`) */
  burn?: boolean
  /**
   * Its subtitles come a stretch at a time (`?kept=1&t=` seconds into the film; the times are the film's own), and
   * the player asks again as it goes on. A provider's film: from what was read of it while it plays. A Matroska
   * file on the server: as all of it would have to be read for all of them. There the answer says how far it goes
   * (`x-subs-to`, seconds).
   */
  kept?: boolean
  /** A live channel's closed captions, which the player asks for as the channel plays (player/liveCaptions.ts) */
  live?: boolean
}

/** `stills`: where to ask for the picture at a moment, for looking around in it (add ?t= seconds; live: since 1970) */
export type PlayPlan =
  /** Live channel through a shared tuner (pause/rewind via the server's buffer) */
  | { type: 'tuner', tuner: TunerStatus, viewer: string, streamUrl: string, stills?: string }
  /** The browser plays the file itself (Range requests go through the server) */
  | {
    type: 'direct'
    url: string
    duration?: number
    media?: MediaProbe
    resume?: number
    audioTracks?: AudioTrackInfo[]
    /** The sound track it is to play, when that isn't the file's first (only for a player that can: `own`) */
    audio?: number
    subtitles?: SubtitleInfo[]
    /** The subtitles it starts with, where somebody's settings ask for some (an index into `subtitles`) */
    subtitle?: number
    reason?: string
    stills?: string
    /** …of which there are only those of what has been played: a provider's film, kept as far as it was read */
    stillsOfSeen?: boolean
    /** …and the parts of it (seconds) that were played before this, of which the server still has them */
    stillsOf?: [number, number][]
  }
  /** ffmpeg output (fragmented MP4) starting at `offset` seconds; seeking asks for a new URL with ?t= */
  | {
    type: 'stream'
    url: string
    offset: number
    duration?: number
    mode: 'remux' | 'transcode'
    media?: MediaProbe
    resume?: number
    audioTracks?: AudioTrackInfo[]
    subtitles?: SubtitleInfo[]
    /** The sound track it plays, when that isn't the file's first (an index into `audioTracks`) */
    audio?: number
    /** The subtitles it starts with, where somebody's settings ask for some (an index into `subtitles`) */
    subtitle?: number
    reason: string
    hls?: boolean
    stills?: string
    stillsOfSeen?: boolean
    stillsOf?: [number, number][]
    /** A recording that is still being made: there will be more of it */
    inProgress?: boolean
  }
  /** MPEG-TS over HTTP for mpegts.js (catch-up, TS movies) */
  | { type: 'ts', url: string, duration?: number, resume?: number, live?: boolean }
  /** HLS through the server's rewriting proxy; an iPhone's live channel (`tuner`: the one it comes from) */
  | { type: 'hls', url: string, duration?: number, resume?: number, live?: boolean, tuner?: string }
  /** A recording file (TS) read by byte ranges, so seeking works while it's still being written */
  | {
    type: 'recording'
    url: string
    size: number
    duration: number
    inProgress: boolean
    started: number
    stills?: string
  }

export const AUDIO_LABEL: Record<string, string> = {
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital Plus',
  dts: 'DTS',
  truehd: 'Dolby TrueHD',
  aac: 'AAC',
  mp3: 'MP3',
  mp2: 'MPEG audio',
  opus: 'Opus',
  flac: 'FLAC',
  vorbis: 'Vorbis',
  pcm_s16le: 'PCM',
}
export const channelLabel = (n?: number) =>
  (!n ? '' : n === 1 ? 'Mono' : n === 2 ? 'Stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n} ch`)

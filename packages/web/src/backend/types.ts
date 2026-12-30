// Answers of the server that are put together for the UI (see backend.ts).

import type { Channel, Movie, Programme, Series } from '@broadcastr/core/types'
import type { Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'

/** What a search finds */
export interface SearchResults {
  channels: Channel[]
  movies: Movie[]
  series: Series[]
  /** Nothing was called what was typed: this, with a word put right, is what was searched for */
  meant?: string
  /** TMDB may have better names, posters and an order for these */
  more?: boolean
}

export interface ProgrammeHit { p: Programme, channels: Channel[] }

/** What guide channels have on now, by their key (null: nothing) */
export type OnNow = Record<string, Pick<Programme, 'title' | 'sub' | 'start' | 'stop'> | null>

/** The scores themselves, which change by the minute */
export interface SportsScores {
  games: Game[]
  tomorrow: Game[]
  yesterday: Game[]
  /** From before yesterday, those that can still be watched */
  older: Game[]
  error: string | null
}
/** … and with them where each game can be watched */
export interface SportsData extends SportsScores {
  options: Map<string, WatchOption[]>
  progGame: Map<string, string>
  replayed: Map<string, string>
}

export interface TmdbStatus {
  on: boolean
  found: number
  missed: number
  errors: number
  lastError: string
  /** Requests sent to TMDB since the server started */
  requests?: number
  /** Times TMDB said "too many requests" */
  refused?: number
}

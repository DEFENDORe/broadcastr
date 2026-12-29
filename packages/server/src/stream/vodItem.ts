// A movie, an episode, a recording or catch-up as what plays it knows it, and one that is being watched.

import type { MediaProbe } from '@broadcastr/core/types'
import { isOwnSource } from '@broadcastr/core/lib/util'
import type { Ctx } from '../http/router'
import { ff } from './ffmpeg'

export type VodKind = 'movie' | 'episode'

export interface VodItem {
  /** (a recording and catch-up come by here only to be converted: see `converted`) */
  kind: VodKind | 'recording' | 'catchup'
  id: string
  title: string
  input: string
  local: boolean
  sourceId: string
  ext: string
  media?: MediaProbe
  duration?: number
}

export interface VodSession {
  id: string
  userId?: string
  userName?: string
  kind: string
  itemKind: string
  itemId: string
  /** Where it streams from (a provider's connections are limited) */
  sourceId: string
  title: string
  started: number
  mode: string
  bytes: number
  client?: string
  device?: string
  open: number
  /** Streamed to an outside app (counted in watch history when it ends) */
  appPlay?: Ctx['appPlay']
}

/** On a media server (Plex, Jellyfin, Emby) */
export const fromServer = (it: VodItem) => !it.local && isOwnSource(it.sourceId)

/** Pictures from it while looking for a place: only where that costs no provider connection */
export const hasStills = (it: VodItem) => ff().ok && (it.local || isOwnSource(it.sourceId))

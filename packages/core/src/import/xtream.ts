// Xtream Codes API client. Works anywhere: the caller supplies how JSON is fetched
// (the server fetches directly).

export type JsonFetcher = <T = unknown>(url: string) => Promise<T>

import type { Source } from '../types'

export interface XtreamCategory { category_id: string | number, category_name: string }
export interface XtreamLive {
  num?: number
  name: string
  stream_id: number
  stream_icon?: string
  epg_channel_id?: string | null,
  category_id?: string | number | null
  category_ids?: (string | number)[]
  tv_archive?: number
  tv_archive_duration?: number | string
}
export interface XtreamVod {
  num?: number, name: string, stream_id: number, stream_icon?: string, rating?: string | number, rating_5based?: number,
  added?: string | number, category_id?: string | number | null, container_extension?: string, year?: string
}
export interface XtreamSeries {
  num?: number
  name: string
  series_id: number
  cover?: string
  plot?: string
  rating?: string | number,
  releaseDate?: string
  release_date?: string
  last_modified?: string | number
  category_id?: string | number | null
  year?: string
}
export interface XtreamEpisode {
  id: string | number
  episode_num: number | string
  title: string
  container_extension?: string
  season?: number | string,
  info?: { plot?: string, duration_secs?: number, movie_image?: string }
}
export interface XtreamSeriesInfo {
  info?: { name?: string, plot?: string, cover?: string, backdrop_path?: string[] }
  episodes?: Record<string, XtreamEpisode[]> | XtreamEpisode[][]
}
export interface XtreamAuth {
  user_info?: {
    auth?: number | string
    status?: string
    exp_date?: string | number | null
    max_connections?: string | number
    active_cons?: string | number
    message?: string
    is_trial?: string | number
    allowed_output_formats?: unknown
  }
  server_info?: { url?: string, port?: string, https_port?: string, server_protocol?: string, timezone?: string }
}

export function normalizeServer (server: string) {
  let s = server.trim()
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  return s.replace(/\/+$/, '').replace(/\/(player_api\.php|get\.php).*$/i, '')
}

export class XtreamClient {
  readonly base: string
  constructor (private src: Pick<Source, 'server' | 'username' | 'password'>, private getJson: JsonFetcher) {
    this.base = normalizeServer(src.server || '')
  }

  private api<T> (params: Record<string, string | number> = {}) {
    const q = new URLSearchParams({ username: this.src.username || '', password: this.src.password || '' })
    for (const [k, v] of Object.entries(params)) q.set(k, String(v))
    return this.getJson<T>(`${this.base}/player_api.php?${q}`)
  }

  /** What the provider says about this login, accepted or not (throws only when it can't be asked) */
  account () { return this.api<XtreamAuth>() }

  async auth () {
    const a = await this.account()
    const ok = a?.user_info && String(a.user_info.auth) === '1'
    if (!ok) throw new Error(a?.user_info?.message || 'Login failed. Check the server, username and password.')
    return a
  }

  liveCategories () { return this.api<XtreamCategory[]>({ action: 'get_live_categories' }) }
  vodCategories () { return this.api<XtreamCategory[]>({ action: 'get_vod_categories' }) }
  seriesCategories () { return this.api<XtreamCategory[]>({ action: 'get_series_categories' }) }
  liveStreams () { return this.api<XtreamLive[]>({ action: 'get_live_streams' }) }
  vodStreams () { return this.api<XtreamVod[]>({ action: 'get_vod_streams' }) }
  series () { return this.api<XtreamSeries[]>({ action: 'get_series' }) }
  vodInfo (streamId: number) {
    return this.api<{ info?: Record<string, unknown>, movie_data?: Record<string, unknown> }>({
      action: 'get_vod_info',
      vod_id: streamId,
    })
  }
  seriesInfo (seriesId: number) {
    return this.api<XtreamSeriesInfo>({ action: 'get_series_info', series_id: seriesId })
  }

  get xmltvUrl () {
    const q = new URLSearchParams({ username: this.src.username || '', password: this.src.password || '' })
    return `${this.base}/xmltv.php?${q}`
  }

  liveUrl (streamId: number, ext: 'ts' | 'm3u8' = 'ts') {
    return `${this.base}/live/${encodeURIComponent(this.src.username || '')}/${encodeURIComponent(this.src.password || '')}/${streamId}.${ext}`
  }
  movieUrl (streamId: number, ext = 'mp4') {
    return `${this.base}/movie/${encodeURIComponent(this.src.username || '')}/${encodeURIComponent(this.src.password || '')}/${streamId}.${ext}`
  }
  episodeUrl (episodeId: number, ext = 'mp4') {
    return `${this.base}/series/${encodeURIComponent(this.src.username || '')}/${encodeURIComponent(this.src.password || '')}/${episodeId}.${ext}`
  }
}

export const toArray = <T>(v: unknown): T[] =>
  Array.isArray(v) ? v as T[] : v && typeof v === 'object' ? Object.values(v) as T[] : []

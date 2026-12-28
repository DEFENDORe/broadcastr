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
    auth?: number | string | boolean | null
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
  // (what people paste: the address of the playlist, the guide or the portal of the same provider)
  return s.replace(/\/(player_api|panel_api|get|xmltv)\.php.*$/i, '').replace(/\/c\/?$/, '').replace(/\/+$/, '')
}

/** What providers answer to a mistyped login, in their own few words ("Invalid login", "Wrong password") */
const JUST_WRONG = /\b(invalid|wrong|incorrect|bad|fail\w*|denied|unauthori[sz]ed|not found|no (such )?user)\b/i

/**
 * Why a provider didn't take a login. Its own words only say more than ours where they aren't just "wrong": that an
 * account ran out, for one, or where a server of our own says where to look the login up.
 */
function turnedDown (message: unknown) {
  const said = typeof message === 'string' ? message.trim().slice(0, 200) : ''
  if (said && !(said.length <= 40 && JUST_WRONG.test(said))) return `Your provider turned this login down: “${said}”`
  return "Your provider didn't accept that username or password. Check both for capitals and spaces."
}

/** Was the login taken? Most say 1, some true, and a few only that the account is active */
export const accepted = (ui: XtreamAuth['user_info']) => !!ui && (ui.auth === undefined || ui.auth === null
  ? /^active$/i.test(String(ui.status ?? '')) : /^(1|true)$/i.test(String(ui.auth)))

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
    if (!accepted(a?.user_info)) throw new Error(turnedDown(a?.user_info?.message))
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

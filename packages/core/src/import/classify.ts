// Whether an entry of a playlist is a channel, a movie or an episode: M3U files do not say, their addresses do.

import type { M3uItem } from './M3uParser'
import { parseEpisodeTitle, fileExt } from '../lib/util'

const MOVIE_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'webm', 'wmv', 'flv', 'mpg', 'mpeg', 'm2ts', 'vob',
  'ogv', 'divx', '3gp'])

/**
 * A playlist of pieces in a folder called "movies" or "series" is a film channel, as a rule. It is a film or an episode
 * where the address is an Xtream one (/movie/user/password/id), or its title says so: "Film (2020)", "Show S01E02".
 */
const isLiveHls = (url: string, title: string) => fileExt(url) === 'm3u8' && /\/(movies?|series)\//.test(url)
  && !/\/(movie|series)\/[^/]+\/[^/]+\/\d+\.m3u8/.test(url)
  && !/\(\s*(19|20)\d{2}\s*\)/.test(title) && !parseEpisodeTitle(title)

export function classifyM3u (item: M3uItem): 'live' | 'movie' | 'episode' {
  const { type } = item
  if (type && /^(live|live ?tv|channels?|tv|radio)$/.test(type)) return 'live'
  if (type && /^(movies?|vod|films?)$/.test(type)) return 'movie'
  if (type && /^(series|serie|episodes?|tv ?shows?)$/.test(type)) return 'episode'
  const u = item.url.toLowerCase()
  if (isLiveHls(u, item.title)) return 'live'
  if (/\/series\//.test(u)) return 'episode'
  if (/\/movies?\//.test(u)) return parseEpisodeTitle(item.title) ? 'episode' : 'movie'
  const ext = fileExt(item.url)
  if (MOVIE_EXTS.has(ext)) return parseEpisodeTitle(item.title) ? 'episode' : 'movie'
  return 'live'
}


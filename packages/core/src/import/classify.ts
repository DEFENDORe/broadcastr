// Whether an entry of a playlist is a channel, a movie or an episode: M3U files do not say, their addresses do.

import type { M3uItem } from './M3uParser'
import { parseEpisodeTitle, fileExt } from '../lib/util'

const MOVIE_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'm4v', 'webm', 'wmv', 'flv', 'mpg', 'mpeg'])

export function classifyM3u (item: M3uItem): 'live' | 'movie' | 'episode' {
  const u = item.url.toLowerCase()
  if (/\/series\//.test(u)) return 'episode'
  if (/\/movies?\//.test(u)) return parseEpisodeTitle(item.title) ? 'episode' : 'movie'
  const ext = fileExt(item.url)
  if (MOVIE_EXTS.has(ext)) return parseEpisodeTitle(item.title) ? 'episode' : 'movie'
  return 'live'
}


// The provider address of a channel, movie, episode or archive programme. These never leave the
// server: clients get broadcastr URLs, so logins in stream URLs stay private.

import type { Channel, Movie, Episode, Series, Source } from '@broadcastr/core/types'
import { XtreamClient } from '@broadcastr/core/import/xtream'
import { catchupUrl } from '@broadcastr/core/lib/catchup'
import { HttpError } from '../http/router'

const noFetch = () => Promise.reject(new Error('not used'))

/**
 * Media servers keep their login out of the database: stored addresses are paths, completed here (set by
 * MediaServers)
 */
export const media: { resolve: (sourceId: string, path: string) => string } = {
  resolve: () => { throw new HttpError(404, 'The media server for this item was removed.') },
}


const STREAM = /^(https?|rtmp[est]?|rtmps|rtsps?|udp|rtp|srt|mms[ht]?):\/\//i
/**
 * Something before a colon that is not a drive letter: ffmpeg reads it as a protocol, options and all
 * ("subfile,,start,0,,:")
 */
const OTHER_SCHEME = /^[^/\\:]{2,}:/

/**
 * An address from a playlist, checked before it is handed to ffmpeg. Playlists are not trusted,
 * and ffmpeg reads more than streams: "concat:", "subfile:", "pipe:", "tcp:" and friends reach
 * files and the local network in ways no playlist has a reason to. A network stream is fine, and
 * so is a plain file path or file:// (a playlist of your own files); nothing else.
 */
function checked (url: string, what: string, src?: Source): string {
  // (an address given from outside the home is for the internet only: no file here, no device beside it)
  if (src?.publicOnly && !/^https?:\/\//i.test(url)) {
    throw new HttpError(403, `This ${what} was added from outside the home, so only a web address can be played.`, 'home_only')
  }
  if (STREAM.test(url) || /^file:\/\//i.test(url) || !OTHER_SCHEME.test(url)) return url
  throw new HttpError(
    400,
    `The playlist gives this ${what} an address that is not a stream (${url.split(':')[0].slice(0, 16)}:…), so it can't be played.`
  )
}

export function liveUrl (ch: Channel, src: Source | undefined): string {
  if (!src) throw new HttpError(404, 'The source for this channel was removed.')
  if (src.type === 'xtream') return new XtreamClient(src, noFetch).liveUrl(ch.streamId!, src.liveFormat ?? 'ts')
  if (!ch.url) throw new HttpError(404, 'This channel has no stream URL.')
  return checked(ch.url, 'channel', src)
}

export function movieUrl (m: Movie & { path?: string }, src: Source | undefined): string {
  if (m.path) return m.path
  if (m.sourceId.startsWith('srv:')) return media.resolve(m.sourceId, m.url ?? '')
  if (!src) throw new HttpError(404, 'The source for this movie was removed.')
  if (src.type === 'xtream') return new XtreamClient(src, noFetch).movieUrl(m.streamId!, m.ext)
  if (!m.url) throw new HttpError(404, 'This movie has no stream URL.')
  return checked(m.url, 'movie', src)
}

export function episodeUrl (e: Episode & { path?: string }, series: Series, src: Source | undefined): string {
  if (e.path) return e.path
  if (series.sourceId.startsWith('srv:')) return media.resolve(series.sourceId, e.url ?? '')
  if (!src) throw new HttpError(404, 'The source for this show was removed.')
  if (src.type === 'xtream') return new XtreamClient(src, noFetch).episodeUrl(e.streamId!, e.ext)
  if (!e.url) throw new HttpError(404, 'This episode has no stream URL.')
  return checked(e.url, 'episode', src)
}

export function archiveUrl (ch: Channel, src: Source | undefined, start: number, stop: number): string {
  if (!src) throw new HttpError(404, 'The source for this channel was removed.')
  const u = catchupUrl(ch, src, start, stop)
  if (!u) throw new HttpError(400, 'This channel has no catch-up archive.')
  return checked(u, 'programme', src)
}

export type StreamKind = 'ts' | 'hls' | 'file' | 'other'

/** How a URL should be read */
export function kindOf (url: string): StreamKind {
  if (!/^https?:/i.test(url)) return /^(rtmp|rtsp|udp|rtp|srt|mms)/i.test(url) ? 'other' : 'file'
  let path = url
  try { path = new URL(url).pathname } catch { /* keep */ }
  const ext = /\.([a-z0-9]{2,5})$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  if (ext === 'm3u8' || ext === 'm3u' || /[?&](output|extension|type|format)=(hls|m3u8)\b/i.test(url)) return 'hls'
  if (ext === 'ts' || ext === 'mts' || ext === 'm2ts' || !ext) return 'ts'
  return 'file'
}

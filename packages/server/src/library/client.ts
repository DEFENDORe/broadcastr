// What a media server is asked for, whichever kind it is, and how its answers look (plex.ts and jellyfin.ts).

import type { MediaProbe } from '@broadcastr/core/types'
import type { Skip } from '@broadcastr/core/lib/skips'
import { UpstreamError, upstream } from '../net/fetch'

export const PAGE = 300

export interface Section { key: string, name: string, kind: 'movies' | 'tv' }
export interface Item {
  id: string, name: string, year?: string, plot?: string, rating?: number, genres?: string[], added?: number
  poster?: string, backdrop?: string, tmdbId?: number
  /** Age rating as the media server has it (PG-13, TV-14…) */
  cert?: string
  /** Path on the media server that returns the file itself */
  file?: string, ext?: string, duration?: number, media?: MediaProbe
  seriesId?: string, season?: number, episode?: number
}

/** What each kind of server needs to answer */
export interface Client {
  info (): Promise<{ name: string, version?: string }>
  sections (): Promise<Section[]>
  movies (s: Section, start: number): Promise<Item[]>
  shows (s: Section, start: number): Promise<Item[]>
  episodes (s: Section, start: number): Promise<Item[]>
  /** What the server knows about intros and credits in one item */
  skips (id: string, duration?: number): Promise<Skip[]>
  /** Adds the login to a stored path */
  sign (path: string): string
}

export const extOf = (p?: string) => /\.([a-z0-9]{2,5})$/i.exec((p ?? '').split('?')[0])?.[1]?.toLowerCase()
export const base = (url: string) => url.trim().replace(/\/+$/, '')

export async function json<T> (url: string, headers: Record<string, string>, init: {
  method?: string
  body?: string
} = {}): Promise<T> {
  let res: Response
  if (init.body !== undefined) {
    // upstream() has no body option: these few calls (sign-in) go direct
    try {
      res = await fetch(url, {
        method: init.method ?? 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
        body: init.body,
        signal: AbortSignal.timeout(20_000),
      })
    } catch (e) {
      throw new UpstreamError(`Couldn't reach ${new URL(url).host}: ${(e as Error).message}`, 502)
    }
  } else {
    res = await upstream(url, {
      timeout: 60_000,
      method: init.method,
      headers: { accept: 'application/json', ...headers },
    })
  }
  if (res.status === 401 || res.status === 403) {
    res.body?.cancel().catch(() => undefined)
    throw new UpstreamError('The media server refused the sign-in. Check the token or the user name and password.', 401)
  }
  if (!res.ok) {
    res.body?.cancel().catch(() => undefined)
    throw new UpstreamError(`The media server answered ${res.status}.`, res.status)
  }
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new UpstreamError(
      text.trim().startsWith('<')
        ? 'That address returned a web page, not a media server. Check the address and port.'
        : 'The media server returned something unexpected.'
    )
  }
}

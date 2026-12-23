// A source's logins and how many streams each allows. Some providers sell one login that plays
// several streams at once; others hand out a separate username and password for every stream
// bought. A source has its own login and may list more: each stream is opened with a login that
// has a stream to spare, and its address is rewritten to carry that login.

import type { Source, SourceLogin } from '../types'

/** Streams a login allows when nobody set a number and the provider didn't say: most accounts allow one */
const DEFAULT_STREAMS = 1

export interface Login { username: string, password: string }

/**
 * The login the source's stream addresses carry: its own for Xtream; for a playlist, the one in
 * the playlist's address (get.php?username=…&password=…), else the one entered beside it.
 */
export function ownLogin (src: Pick<Source, 'type' | 'username' | 'password' | 'url'>): Login | undefined {
  if (src.type === 'm3u' && src.url) {
    try {
      const q = new URL(src.url).searchParams
      const username = q.get('username')
      const password = q.get('password')
      if (username && password) return { username, password }
    } catch { /* not an address: fall through to the fields */ }
  }
  return src.username && src.password ? { username: src.username, password: src.password } : undefined
}

/** Streams one extra login allows at once (0: not used, the provider refused it) */
export function loginStreams (l: SourceLogin): number {
  if (l.problem) return 0
  return Math.max(0, l.maxConnections ?? (l.account?.maxConnections || DEFAULT_STREAMS))
}

/**
 * Streams each of a source's logins allows at once: its own login first, then the extra ones.
 * A number set by hand wins, then what the provider reports, then one. [0] means "no limit":
 * the source was told not to hold anything back, or is not a provider at all (a library folder,
 * a media server).
 */
export function streamLimits (src: Source | undefined): number[] {
  if (!src || (src.type !== 'xtream' && src.type !== 'm3u')) return [0]
  const own = Math.max(0, src.maxConnections ?? (src.account?.maxConnections || DEFAULT_STREAMS))
  if (!own) return [0]
  // Extra logins can only be used when the address shows where the login goes
  const extra = src.logins?.length && ownLogin(src) ? src.logins.map(loginStreams) : []
  return [own, ...extra]
}

/** Streams the source allows at once over all its logins (0: no limit) */
export const totalStreams = (src: Source | undefined) => streamLimits(src).reduce((a, b) => a + b, 0)

const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/**
 * A stream address with one login swapped for another. Logins sit in the path as two parts in a
 * row (/live/user/pass/123.ts) or in the query (?username=user&password=pass); anything else is
 * left alone, and so is the rest of the address, byte for byte (some carry signed tokens).
 */
export function swapLogin (url: string, from: Login, to: Login): string {
  const m = /^(https?:\/\/[^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(url)
  if (!m || (from.username === to.username && from.password === to.password)) return url
  const parts = m[2].split('/')
  for (let i = 0; i < parts.length - 1; i++) {
    if (decoded(parts[i]) !== from.username || decoded(parts[i + 1]) !== from.password) continue
    parts[i] = encodeURIComponent(to.username)
    parts[i + 1] = encodeURIComponent(to.password)
    break
  }
  const query = (m[3] ?? '').replace(/([?&])([^=&]*)=([^&]*)/g, (whole, sep: string, key: string, value: string) => {
    const v = decoded(value.replace(/\+/g, ' '))
    const isUser = v === from.username
    const isPass = v === from.password
    if (!isUser && !isPass) return whole
    // A login whose username and password are the same word: the name of the field decides
    const pass = isPass && (!isUser || /pass|pwd/i.test(key))
    return `${sep}${key}=${encodeURIComponent(pass ? to.password : to.username)}`
  })
  return m[1] + parts.join('/') + query + (m[4] ?? '')
}

/** A stream address of the source as its login number `n` asks for it (0: the source's own, unchanged) */
export function loginUrl (url: string, src: Source | undefined, n: number): string {
  const to = n > 0 ? src?.logins?.[n - 1] : undefined
  const from = src && to ? ownLogin(src) : undefined
  return from && to ? swapLogin(url, from, to) : url
}

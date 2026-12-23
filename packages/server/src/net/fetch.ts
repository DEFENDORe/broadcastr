// Outgoing requests to providers, guides, TMDB, ESPN: one place for the User-Agent, timeouts,
// readable errors and (optionally) refusing private-network addresses.

import { lookup } from 'node:dns/promises'
import net from 'node:net'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

export class UpstreamError extends Error {
  /** `code`: what Node calls it, when no answer came at all */
  constructor (message: string, public status?: number, public code?: string) { super(message) }
}

export interface FetchOpts {
  userAgent?: string
  /** Time to wait for the response headers */
  timeout?: number
  signal?: AbortSignal
  headers?: Record<string, string>
  method?: string
  body?: string
  /** Refuse private/LAN addresses (image proxy for non-admins etc.) */
  publicOnly?: boolean
  /**
   * What to call the other side when it can't be reached, in place of its host. Whoever plays something reads
   * that message, and it goes into a notification on a phone: a provider's address stays on the server.
   */
  who?: string
}

/** For whatever is fetched from a provider on somebody's behalf (a channel, a film, the archive) */
export const PROVIDER = 'your provider'

export function isPrivateIp (ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  const v = ip.toLowerCase()
  const wrapped = /^(?:::ffff:|64:ff9b::)(.+)$/.exec(v)
  if (wrapped) {
    // An IPv4 address inside an IPv6 one (::ffff:… and the NAT64 prefix): judge the IPv4 address.
    // URLs turn [::ffff:127.0.0.1] into [::ffff:7f00:1], so both spellings are read.
    const v4 = unwrapV4(wrapped[1])
    return v4 ? isPrivateIp(v4) : true
  }
  // loopback, unspecified, unique local (fc00::/7), link- and site-local (fe80::/9), multicast
  return v === '::1' || v === '::' || /^(f[cdf]|fe[89a-f])/.test(v)
}

/** "127.0.0.1", "7f00:1" or "1" (the last 32 bits of an IPv6 address) as a dotted IPv4 address */
function unwrapV4 (tail: string): string | null {
  if (net.isIPv4(tail)) return tail
  const m = /^(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/.exec(tail)
  if (!m) return null
  const hi = parseInt(m[1] ?? '0', 16)
  const lo = parseInt(m[2], 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** The server's own computer (127.x.x.x or ::1). `ip` as in Ctx.ip, without the ::ffff: prefix. */
export function isLoopback (ip: string): boolean {
  return ip === '::1' || (net.isIPv4(ip) && ip.startsWith('127.'))
}

async function checkPublic (url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw new UpstreamError(`Blocked private network address (${host}).`, 403)
  }
}

const MAX_REDIRECTS = 5

let defaultUA = 'VLC/3.0.20 LibVLC/3.0.20'
export const setUserAgent = (ua: string) => { if (ua) defaultUA = ua }

/** fetch() with the provider-friendly User-Agent, a header timeout, and errors people can read. */
export async function upstream (url: string, opts: FetchOpts = {}): Promise<Response> {
  let u: URL
  try { u = new URL(url) } catch { throw new UpstreamError('Invalid URL: ' + url, 400) }
  if (!/^https?:$/.test(u.protocol)) throw new UpstreamError('Only http:// and https:// addresses are supported.', 400)
  if (opts.publicOnly) await checkPublic(u)
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(opts.signal?.reason)
  if (opts.signal) {
    if (opts.signal.aborted) {
      ctrl.abort(opts.signal.reason)
    } else {
      opts.signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  const timer = setTimeout(
    () => ctrl.abort(new UpstreamError('The server took too long to answer.', 504)),
    opts.timeout ?? 20_000
  )
  try {
    const init = {
      method: opts.method ?? 'GET',
      body: opts.body,
      headers: { 'user-agent': opts.userAgent || defaultUA, accept: '*/*', ...opts.headers },
      signal: ctrl.signal,
    }
    // The caller's signal keeps working for the body: aborting it closes the connection to the provider
    if (!opts.publicOnly) return await fetch(u, { ...init, redirect: 'follow' })
    // Public addresses only: redirects are followed by hand so each hop is checked too (a public
    // address must not be able to bounce the request onto the local network)
    for (let hop = 0, at = u; ; hop++) {
      const res = await fetch(at, { ...init, redirect: 'manual' })
      const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (!to) return res
      res.body?.cancel().catch(() => undefined)
      if (hop >= MAX_REDIRECTS) throw new UpstreamError('Too many redirects.', 502)
      try { at = new URL(to, at) } catch { throw new UpstreamError('Invalid redirect.', 502) }
      if (!/^https?:$/.test(at.protocol)) {
        throw new UpstreamError('Only http:// and https:// addresses are supported.', 400)
      }
      await checkPublic(at)
    }
  } catch (e) {
    opts.signal?.removeEventListener('abort', onAbort)
    if (e instanceof UpstreamError) throw e
    const err = e as Error & { cause?: { code?: string, message?: string } }
    if (ctrl.signal.reason instanceof UpstreamError) throw ctrl.signal.reason
    if (err.name === 'AbortError' || opts.signal?.aborted) throw e
    const code = err.cause?.code
    const { who } = opts
    // (the reason an unnamed error gives has the host or its number in it as often as not: left out with `who`)
    const it = who ? who[0].toUpperCase() + who.slice(1) : u.host
    const msg = code === 'ENOTFOUND' ? (who ? `${it}'s server can't be found.` : `Can't find the server ${u.hostname}.`)
      : code === 'ECONNREFUSED' ? `${it} refused the connection.`
        : code === 'ECONNRESET' ? `${it} closed the connection.`
          : code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' ? `${it} didn't answer.`
            : who ? `Couldn't reach ${who}.` : `Couldn't reach ${u.host}: ${err.cause?.message || err.message}`
    throw new UpstreamError(msg, 502, code)
  } finally {
    clearTimeout(timer)
  }
}

async function upstreamOk (url: string, opts: FetchOpts = {}) {
  const res = await upstream(url, opts)
  if (!res.ok) {
    res.body?.cancel().catch(() => undefined)
    throw new UpstreamError(`Server responded ${res.status} ${res.statusText}`.trim(), res.status)
  }
  return res
}

export async function getJson<T = unknown> (url: string, opts: FetchOpts = {}): Promise<T> {
  const res = await upstreamOk(url, { timeout: 60_000, ...opts })
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new UpstreamError(
      text.trim().startsWith('<')
        ? 'Server returned a web page instead of data. Check the server address.'
        : 'Server returned invalid data.'
    )
  }
}

export interface Opened { stream: ReadableStream<Uint8Array>, size: number }

/** Opens a URL or a local file as a byte stream; gzip is undone transparently (playlists, guides). */
export async function openSource (from: string, opts: FetchOpts = {}): Promise<Opened> {
  let raw: Opened
  if (/^https?:\/\//i.test(from)) {
    const res = await upstreamOk(from, { timeout: 60_000, ...opts })
    if (!res.body) throw new UpstreamError('Server returned an empty response.')
    const enc = res.headers.get('content-encoding')
    raw = {
      stream: res.body as ReadableStream<Uint8Array>,
      size: !enc || enc === 'identity' ? Number(res.headers.get('content-length')) || 0 : 0,
    }
  } else {
    const path = from.replace(/^file:\/\//, '')
    const st = await stat(path).catch(() => null)
    if (!st) throw new UpstreamError(`File not found: ${path}`)
    raw = { stream: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, size: st.size }
  }
  const reader = raw.stream.getReader()
  const first = await reader.read()
  const rebuilt = new ReadableStream<Uint8Array>({
    start (c) { if (first.done) c.close(); else c.enqueue(first.value) },
    async pull (c) { const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value) },
    cancel (r) { return reader.cancel(r) },
  })
  const b = first.value
  const gz = !!b && b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b
  if (!gz) return { stream: rebuilt, size: raw.size }
  return {
    stream: rebuilt.pipeThrough(new DecompressionStream(
      'gzip'
    ) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>),
    size: 0,
  }
}

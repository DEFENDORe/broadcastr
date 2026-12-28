// Outgoing requests to providers, guides, TMDB, ESPN: one place for the User-Agent, timeouts,
// readable errors and (optionally) refusing private-network addresses.

import { lookup } from 'node:dns'
import { promisify } from 'node:util'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import zlib from 'node:zlib'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Readable, pipeline } from 'node:stream'
import { headersIn } from '@broadcastr/core/lib/streamHeaders'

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
  /** An answer that sends the request on to another address is refused (a router on the home network) */
  noRedirect?: boolean
  /**
   * What to call the other side when it can't be reached, in place of its host. Whoever plays something reads
   * that message, and it goes into a notification on a phone: a provider's address stays on the server.
   */
  who?: string
}

/** Everything that is asked for in what runs in this is as if with `publicOnly`: `onlyPublic.run(true, …)` */
export const onlyPublic = new AsyncLocalStorage<boolean>()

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

const blocked = (host: string) => new UpstreamError(`Blocked private network address (${host}).`, 403)

/**
 * Looks a name up for a connection, and refuses one that leads into the home network. It is asked by the connection
 * itself: looked up beforehand, a name could say one thing when it is checked and another when it is used.
 */
const publicLookup: net.LookupFunction = (host, opts, done) => {
  lookup(host, { ...opts, all: true }, (e, addrs) => {
    const no = e ?? (addrs.some((a) => isPrivateIp(a.address)) ? blocked(host) : null)
    if (no) done(no, '', 0)
    else if (opts.all) done(null, addrs)
    else done(null, addrs[0].address, addrs[0].family)
  })
}
/** For what isn't fetched here but by ffmpeg: refuses an address that leads into the home network */
export async function mustBePublic (url: string) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  const found = net.isIP(host) ? [host] : (await promisify(lookup)(host, { all: true })).map((a) => a.address)
  if (found.some(isPrivateIp)) throw blocked(host)
}
/** Connections of their own: one that somebody else opened to a device at home must never be used again here */
const agents = {
  http: new http.Agent({ keepAlive: true, lookup: publicLookup } as http.AgentOptions),
  https: new https.Agent({ keepAlive: true, lookup: publicLookup } as https.AgentOptions),
}

type Init = { method: string, body?: string, headers: Record<string, string>, signal: AbortSignal }

/** One request to a public address, answered as fetch() would (fetch can't be given a lookup of ours) */
function askPublic (u: URL, init: Init, again = true): Promise<Response> {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // (an address in numbers is never looked up)
  if (net.isIP(host) && isPrivateIp(host)) return Promise.reject(blocked(host))
  return new Promise((resolve, reject) => {
    const tls = u.protocol === 'https:'
    const req = (tls ? https : http).request(u, {
      method: init.method,
      headers: { 'accept-encoding': 'gzip, deflate, br', ...init.headers },
      signal: init.signal,
      agent: tls ? agents.https : agents.http,
    })
    req.on('response', (res) => {
      try { resolve(asResponse(res, u)) } catch (e) { res.destroy(); reject(e) }
    })
    req.on('error', (e: NodeJS.ErrnoException) => {
      // (a connection kept from before may have been closed at the other end just now)
      if (again && req.reusedSocket && e.code === 'ECONNRESET') { resolve(askPublic(u, init, false)); return }
      reject(e instanceof UpstreamError || init.signal.aborted ? e : new TypeError('fetch failed', { cause: e }))
    })
    req.end(init.body)
  })
}

const UNPACK: Record<string, () => NodeJS.ReadWriteStream> = {
  gzip: () => zlib.createGunzip(),
  'x-gzip': () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
}

function asResponse (res: http.IncomingMessage, u: URL): Response {
  const headers = new Headers()
  for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1])
  const status = res.statusCode ?? 0
  const init = { status, statusText: res.statusMessage, headers }
  if ([204, 205, 304].includes(status)) { res.resume(); return new Response(null, init) }
  const unpack = UNPACK[(headers.get('content-encoding') ?? '').trim().toLowerCase()]?.()
  // (whoever reads it hears of an error by the stream itself)
  const body = unpack ? pipeline(res, unpack, () => undefined) as unknown as Readable : res
  return cameFrom(new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, init), u.href)
}

/** An answer says which address it is from: what a playlist lists is found from there */
const cameFrom = (res: Response, url: string) => Object.defineProperty(res, 'url', { value: url })

/**
 * A login in front of the host (http://name:password@host, as Tvheadend and others have it). fetch() refuses such
 * an address, and names it whole in its error: so it goes in a header, as every other program sends it.
 */
function loginOf (u: URL): string | undefined {
  if (!u.username && !u.password) return undefined
  const plain = (v: string) => { try { return decodeURIComponent(v) } catch { return v } }
  return 'Basic ' + Buffer.from(`${plain(u.username)}:${plain(u.password)}`).toString('base64')
}
function withoutLogin (u: URL): URL {
  const bare = new URL(u)
  bare.username = bare.password = ''
  return bare
}

const MAX_REDIRECTS = 5

let defaultUA = 'VLC/3.0.20 LibVLC/3.0.20'
export const setUserAgent = (ua: string) => { if (ua) defaultUA = ua }

/** fetch() with the provider-friendly User-Agent, a header timeout, and errors people can read. */
export async function upstream (url: string, opts: FetchOpts = {}): Promise<Response> {
  let u: URL
  // (what a playlist says this is to be asked for with: it goes before our own)
  const given = headersIn(String(url))
  // (never the address itself: there may be a login in it, and whoever plays something reads this)
  try { u = new URL(given.url) } catch {
    throw new UpstreamError(opts.who
      ? `The address ${opts.who} gave for this can't be used.`
      : "That address can't be used. Check how it is written.", 400)
  }
  if (!/^https?:$/.test(u.protocol)) throw new UpstreamError('Only http:// and https:// addresses are supported.', 400)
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
    const asked: Record<string, string> = {
      'user-agent': opts.userAgent || defaultUA, accept: '*/*', ...given.headers, ...opts.headers,
    }
    const init = { method: opts.method ?? 'GET', body: opts.body, signal: ctrl.signal }
    const own = Object.keys(asked).some((k) => k.toLowerCase() === 'authorization')
    /** The headers for one address: with the login it carries, unless the caller has one of its own */
    const headersFor = (at: URL) => {
      const login = own ? undefined : loginOf(at)
      return login ? { ...asked, authorization: login } : asked
    }
    const bare = withoutLogin(u)
    // The caller's signal keeps working for the body: aborting it closes the connection to the provider
    if (!opts.publicOnly && !onlyPublic.getStore()) {
      const redirect = opts.noRedirect ? 'error' : 'follow'
      const res = await fetch(bare, { ...init, headers: headersFor(u), redirect })
      // (what a playlist there lists needs the login as well)
      if (loginOf(u) && res.url && new URL(res.url).origin === u.origin) {
        const at = new URL(res.url)
        at.username = u.username
        at.password = u.password
        cameFrom(res, at.href)
      }
      return res
    }
    // Public addresses only: redirects are followed by hand so each hop is checked too (a public
    // address must not be able to bounce the request onto the local network)
    for (let hop = 0, at = u; ; hop++) {
      const res = await askPublic(withoutLogin(at), { ...init, headers: headersFor(at) })
      const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (!to) return res
      res.body?.cancel().catch(() => undefined)
      if (opts.noRedirect) throw new UpstreamError('It sends the request elsewhere.', 502)
      if (hop >= MAX_REDIRECTS) throw new UpstreamError('Too many redirects.', 502)
      const from: URL = at
      try { at = new URL(to, from) } catch { throw new UpstreamError('Invalid redirect.', 502) }
      // (another place on the same server is asked for with the same login, and no other server gets it)
      if (at.origin === from.origin && !at.username) { at.username = from.username; at.password = from.password }
      if (!/^https?:$/.test(at.protocol)) {
        throw new UpstreamError('Only http:// and https:// addresses are supported.', 400)
      }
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

/** An answer as text, no more than `max` bytes of it: what is longer is no answer to what was asked */
export async function shortText (res: Response, max: number): Promise<string> {
  if (!res.body) return ''
  const parts: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(parts).toString('utf8')
    parts.push(value)
    if ((size += value.length) <= max) continue
    reader.cancel().catch(() => undefined)
    throw new UpstreamError('The answer was far too long.', 502)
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

/** A provider's list of films may well be 200 MB; one that never ends would fill the memory */
const LONGEST_JSON = 400 << 20

export async function getJson<T = unknown> (url: string, opts: FetchOpts = {}): Promise<T> {
  const res = await upstreamOk(url, { timeout: 60_000, ...opts })
  const text = await shortText(res, LONGEST_JSON)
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

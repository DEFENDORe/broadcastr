// A small HTTP router: method + path pattern → handler. No framework, so streaming responses
// (live TV, files, ffmpeg output) stay plain Node streams with full control over back-pressure.

import { createWriteStream, renameSync, rmSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import type { User } from '@broadcastr/core/types'
import { withoutLogin } from '../data/mask'
import { diskSays } from '../disk'
import { whoAsks } from './whoAsks'

const gz = promisify(gzip)

export class HttpError extends Error {
  constructor (public status: number, message: string, public code?: string) { super(message) }
}

export interface Ctx {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  params: Record<string, string>
  query: URLSearchParams
  user: User | null
  /** Session token this request authenticated with */
  token: string | null
  /** The device it comes from (data/devices.ts), once that is known */
  device?: string
  /** Set when an outside app (IPTV app, HDHomeRun client) streams a movie or episode: what goes in watch history */
  appPlay?: { kind: 'movie' | 'episode', itemId: string, groupId: string, title: string, sub?: string, image?: string }
  body: <T = any>() => Promise<T>
  rawBody: () => Promise<Buffer>
  /** Streams the request body into a file (for uploads of any size), replacing it when complete */
  saveBody: (file: string) => Promise<number>
  json: (data: unknown, status?: number) => Promise<void>
  text: (text: string, status?: number, type?: string) => void
  /** The device's address, also through a reverse proxy that is trusted (http/whoAsks.ts) */
  ip: string
  /** Not from the home network */
  outside: boolean
  /** Outside, though the address is one of the home's (http/whoAsks.ts): for showing, never to decide by */
  homeIp: boolean
  /** It came through a reverse proxy */
  proxied: boolean
  /** The device's connection is https */
  secure: boolean
}

export type Handler = (ctx: Ctx) => Promise<unknown> | unknown

interface Route { method: string, parts: string[], handler: Handler, auth: 'none' | 'user' | 'admin' }

/** The parts of a path as they are read here; whoever judges a path goes by the same ones */
export const partsOf = (pathname: string) => pathname.split('/')
  .filter(Boolean)
  .map((x) => { try { return decodeURIComponent(x) } catch { return x } })

export class Router {
  private routes: Route[] = []

  add (method: string, path: string, handler: Handler, auth: Route['auth'] = 'user') {
    this.routes.push({ method, parts: path.split('/').filter(Boolean), handler, auth })
    return this
  }
  get (path: string, h: Handler, auth?: Route['auth']) { return this.add('GET', path, h, auth) }
  post (path: string, h: Handler, auth?: Route['auth']) { return this.add('POST', path, h, auth) }
  patch (path: string, h: Handler, auth?: Route['auth']) { return this.add('PATCH', path, h, auth) }
  del (path: string, h: Handler, auth?: Route['auth']) { return this.add('DELETE', path, h, auth) }

  match (method: string, pathname: string): { route: Route, params: Record<string, string> } | null {
    const segs = partsOf(pathname)
    for (const r of this.routes) {
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < r.parts.length; i++) {
        const p = r.parts[i]
        if (p === '*') {
          params['*'] = segs.slice(i).join('/')
          i = r.parts.length
          break
        }
        const seg = segs[i]
        if (seg === undefined) { ok = false; break }
        if (p.startsWith(':')) params[p.slice(1)] = seg
        else if (p !== seg) { ok = false; break }
      }
      if (ok && (r.parts.includes('*') || segs.length === r.parts.length)) return { route: r, params }
    }
    return null
  }
}

export function makeCtx (req: IncomingMessage, res: ServerResponse, url: URL): Ctx {
  let bodyBuf: Promise<Buffer> | null = null
  const rawBody = () => (bodyBuf ??= new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      // (somebody not signed in has a sign-in to send and nothing more)
      if (size > (ctx.user ? 64 * 1024 * 1024 : 256 * 1024)) {
        reject(new HttpError(413, 'Request too large'))
        req.removeAllListeners('data')
        req.resume()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => reject(new HttpError(400, 'The request broke off.')))
  }))
  const ctx: Ctx = {
    req, res, url, params: {}, query: url.searchParams, user: null, token: null,
    ...whoAsks(req),
    rawBody,
    saveBody: async (file: string) => {
      const tmp = file + '.part'
      let size = 0
      req.on('data', (c: Buffer) => { size += c.length })
      try {
        await pipeline(req, createWriteStream(tmp))
      } catch (e) {
        rmSync(tmp, { force: true })
        const disk = diskSays(e)
        if (disk) throw new HttpError(507, disk)
        throw new HttpError(400, 'The upload was interrupted. Try again.')
      }
      if (!size) { rmSync(tmp, { force: true }); throw new HttpError(400, 'The file is empty.') }
      renameSync(tmp, file)
      return size
    },
    body: async <T>() => {
      const b = await rawBody()
      if (!b.length) return {} as T
      let got: unknown
      try { got = JSON.parse(b.toString('utf8')) } catch { /* said below */ }
      // (everything that is sent here is an object, and is looked into as one)
      if (!got || typeof got !== 'object' || Array.isArray(got)) throw new HttpError(400, 'Invalid JSON')
      return got as T
    },
    json: async (data, status = 200) => {
      const text = JSON.stringify(data ?? null)
      const headers: Record<string, string | number> = {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      }
      if (text.length > 2048 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
        const zipped = await gz(text, { level: 4 })
        headers['content-encoding'] = 'gzip'
        headers['content-length'] = zipped.length
        res.writeHead(status, headers)
        res.end(req.method === 'HEAD' ? undefined : zipped)
        return
      }
      headers['content-length'] = Buffer.byteLength(text)
      res.writeHead(status, headers)
      res.end(req.method === 'HEAD' ? undefined : text)
    },
    text: (text, status = 200, type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, {
        'content-type': type,
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
      })
      res.end(text)
    },
  }
  return ctx
}

/** Where server errors (HTTP 5xx) are logged (set by the server) */
let httpErrorLog = (msg: string) => console.error('[http] ' + msg)
export const setHttpErrorLog = (fn: (msg: string) => void) => { httpErrorLog = fn }

/** The same fault again within this (ms) is counted, and said once at the end of it */
const SAID_FOR = 10 * 60_000
const MOST_FAULTS = 200
const faults = new Map<string, number>()
/**
 * Tells the log of a fault. Somebody who found a request that fails could send it as often as they like, and push
 * everything else out of the log.
 */
export function logFault (what: string, e: unknown) {
  const text = e instanceof Error ? (e.stack ?? e.message) : String(e)
  // (where it happened, without what was asked for or typed: that may be another thing every time)
  const place = e instanceof Error && e.stack?.split('\n').find((l) => /^\s+at /.test(l))?.trim()
  const key = (place || text.slice(0, 80)) + (e instanceof Error ? e.name : '')
  const more = faults.get(key)
  if (more !== undefined) { faults.set(key, more + 1); return }
  if (faults.size >= MOST_FAULTS) return
  faults.set(key, 0)
  setTimeout(() => {
    const n = faults.get(key)
    faults.delete(key)
    if (n) httpErrorLog(`the same ${n} more time${n === 1 ? '' : 's'} in ten minutes: ${text.split('\n')[0]}`)
  }, SAID_FOR).unref()
  httpErrorLog(`${what}: ${text}`)
}

/**
 * What somebody is told of an error. Node's own are for the log: of a file they say where on the server it is, of a
 * connection which address it was, and of a mistake in here nothing anybody could do something with.
 */
function toldOf (e: unknown): { message: string, code?: string } {
  if (e instanceof HttpError) return e
  if (!(e instanceof Error)) return { message: String(e) }
  const { code, syscall, path, status } = e as NodeJS.ErrnoException & { status?: number }
  const disk = diskSays(e)
  if (disk) return { message: disk, code: 'disk' }
  const nodes = syscall || path || /^(ERR|E[A-Z]+$)/.test(String(code ?? ''))
  if (!status && (nodes || e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError)) {
    return { message: 'Something went wrong on the server. Activity → Logs says more.' }
  }
  return { message: e.message, code }
}

export function sendError (ctx: Ctx, e: unknown) {
  const { res } = ctx
  const status = e instanceof HttpError ? e.status : (e as { status?: number })?.status || 500
  const { message, code } = toldOf(e)
  if (status >= 500) {
    logFault(`${ctx.req.method} ${withoutLogin(ctx.url.pathname)}`, e)
  }
  if (res.headersSent) { res.destroy(); return }
  const body = JSON.stringify({
    error: message,
    code,
    ...((e as { busy?: unknown }).busy ? { busy: (e as { busy?: unknown }).busy } : {}),
  })
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** Parses a Range header against a known size. Returns null for "whole file". */
export function parseRange (
  header: string | undefined,
  size: number
): { start: number, end: number } | null | 'invalid' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  let start: number, end: number
  if (m[1] === '') { // suffix: last N bytes
    const len = Number(m[2]); if (!len) return 'invalid'
    start = Math.max(0, size - len); end = size - 1
  } else {
    start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start >= size || start > end) return 'invalid'
  return { start, end }
}

/**
 * Sends a file stream as the response. A read that fails part-way (a network share that drops, a
 * file removed meanwhile) ends the connection, so the player retries instead of waiting for ever
 * for the rest; a client that leaves closes the file.
 */
export function pipeFile (rs: import('node:fs').ReadStream, res: ServerResponse) {
  rs.on('error', () => res.destroy())
  res.on('close', () => rs.destroy())
  rs.pipe(res)
}

/** Waits until a response can take more data (or the client left), without leaking listeners. */
export function drained (res: import('node:http').ServerResponse): Promise<void> {
  if (res.destroyed || res.writableEnded) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done)
      res.off('close', done)
      resolve()
    }
    res.on('drain', done)
    res.on('close', done)
  })
}

/** Waits until a pipe can take more, or the stream is being stopped (leaving no listeners behind either way) */
export function canWrite (pipe: NodeJS.WritableStream, stop: AbortSignal): Promise<void> {
  if (stop.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      pipe.off('drain', done)
      pipe.off('close', done)
      stop.removeEventListener('abort', done)
      resolve()
    }
    pipe.on('drain', done)
    pipe.on('close', done)
    stop.addEventListener('abort', done)
  })
}

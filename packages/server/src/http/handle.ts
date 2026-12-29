// Every request to the server, on whichever door it came in: the web client's files, what other apps ask for, and
// /api/, where it is seen who is asking and whether they may.

import type http from 'node:http'
import type { App } from '../app'
import type { Outputs } from '../api/outputs'
import type { Devices } from '../data/devices'
import { withoutLogin } from '../data/mask'
import { forOtherPlayer } from './auth'
import { makeCtx, sendError, HttpError, logFault, type Router } from './router'
import { staticFiles } from './static'

/** How long (ms) somebody who isn't signed in may take to send what they send: a sign-in, and nothing larger */
const SEND_WITHIN = 15_000
/** Of a recording as it is, or of catch-up, players ask for a piece at a time: still watched this long after one */
const BETWEEN_PIECES = 15_000
/** What is sent as it is, and is in neither the open channels nor the films (`activity`) */
const AS_IT_IS = /^\/api\/(recordings\/[^/]+\/file|proxy)$/

const DATA_CSP = "default-src 'none'; sandbox"

/**
 * Does a request come from a page of this server? An Origin that is no address ("null": a page in a sandbox, or
 * opened from a file) is somebody else's.
 */
const sameSite = (origin: string, host: string | undefined) => {
  try { return new URL(origin).host === host } catch { return false }
}

export function requestHandler (
  app: App, { router, outputs, devices, webDir }: { router: Router, outputs: Outputs, devices: Devices, webDir: string }
) {
  const serveStatic = staticFiles(webDir)

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    // Nothing a request does may take the server down (a malformed address used to)
    handle(req, res).catch((e) => {
      const path = withoutLogin(req.url?.split('?')[0] ?? '')
      logFault(`${req.method} ${path}`, e)
      try {
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain' })
        res.end('Bad request')
      } catch { /* gone */ }
    })
  }

  /** A request that is never finished would hold its connection for ever: there is no other limit (long uploads) */
  const mustEnd = (req: http.IncomingMessage) => {
    if (req.complete || !(req.headers['content-length'] || req.headers['transfer-encoding'])) return
    const timer = setTimeout(() => { if (!req.complete) req.destroy() }, SEND_WITHIN)
    timer.unref()
    req.once('close', () => clearTimeout(timer))
  }
  /** Who is sent a recording or catch-up: how many requests they have open, and when the last one ended */
  const sentAsIs = new Map<string, { open: number, ended: number }>()
  const noteSent = (who: string, res: http.ServerResponse) => {
    if (res.destroyed) return
    const x = sentAsIs.get(who) ?? { open: 0, ended: 0 }
    sentAsIs.set(who, x)
    x.open++
    res.once('close', () => { x.open--; x.ended = Date.now() })
  }
  const watchingAsIs = () => {
    for (const [who, x] of sentAsIs) if (!x.open && Date.now() - x.ended > BETWEEN_PIECES) sentAsIs.delete(who)
    return sentAsIs.size
  }
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (!URL.canParse(req.url || '/', 'http://localhost')) {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' })
      res.end('Bad request')
      return
    }
    const url = new URL(req.url || '/', 'http://localhost')
    // Everything except the web client's own files is data, and much of it is passed on from
    // providers and guides. None of it may ever run as a page of this site (a provider answering
    // with HTML or an SVG where a picture or a video segment was expected), so it is all sandboxed.
    // Players, <img> and fetch() are unaffected; only opening such an answer as a page is.
    res.setHeader('content-security-policy', DATA_CSP)
    res.setHeader('x-content-type-options', 'nosniff')
    // Over our own https (remote access), a browser is told to never ask this name in the clear again
    if ((req.socket as { encrypted?: boolean }).encrypted) {
      res.setHeader('strict-transport-security', 'max-age=15552000')
    }
    // Xtream Codes API, HDHomeRun and playlists for other apps
    if (!url.pathname.startsWith('/api/')) mustEnd(req)
    if (!url.pathname.startsWith('/api/') && outputs.handle(req, res, url)) return
    if (!url.pathname.startsWith('/api/')) {
      res.removeHeader('content-security-policy')
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url)
      res.writeHead(405); res.end(); return
    }
    const ctx = makeCtx(req, res, url)
    try {
      const m = router.match(req.method || 'GET', url.pathname)
      if (!m) {
        mustEnd(req)
        throw new HttpError(404, 'Not found')
      }
      ctx.params = m.params
      app.auth.authenticate(ctx)
      if (!ctx.user) mustEnd(req)
      // (from outside, a link for another player opens no more than the playlist it came from would)
      const off = ctx.outside && forOtherPlayer(ctx) ? outputs.off('streams', ctx) : undefined
      if (off) throw off
      devices.follow(ctx)
      if (m.route.auth !== 'none' && !ctx.user) throw new HttpError(401, 'Please sign in.', 'auth')
      if (m.route.auth === 'admin' && ctx.user?.role !== 'admin') throw new HttpError(403, 'Only an admin can do that.')
      // Cross-site requests can't use the session cookie to change things
      const origin = req.headers.origin
      if (origin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '') && !sameSite(origin, req.headers.host)) {
        throw new HttpError(403, 'Cross-site request refused')
      }
      if (AS_IT_IS.test(url.pathname)) noteSent(`${ctx.user?.id}:${ctx.device ?? ctx.ip}`, res)
      await m.route.handler(ctx)
    } catch (e) {
      sendError(ctx, e)
    }
  }

  return {
    onRequest,
    /** How many are being sent a recording or catch-up as it is */
    watchingAsIs,
  }
}

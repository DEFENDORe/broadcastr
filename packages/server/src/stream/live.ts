// A live channel as one continuous MPEG-TS response, for players that simply read a stream
// (VLC, IPTV apps through the Xtream API, HDHomeRun clients). The web client reads tuners its own
// way (api/routes/playback.ts): it keeps its place in the buffer, these players just follow live.

import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { HttpError, drained } from '../http/router'
import { BehindError, type Tuner } from './tuner'

/** Refused within this long (ms), nothing was waited for … */
const AT_ONCE = 1000
/** … and it is asked once more after this long (ms) */
const ONCE_MORE = 700

/**
 * Sends a channel to one client until it leaves or the channel ends. `open` gets the tuner, which
 * can take seconds (waiting for a provider connection). A client that gives up meanwhile is noticed
 * here: its `signal` takes it out of the queue, or the channel it only passed would be opened for
 * nobody, and the next one have to wait for that.
 *
 * Returns when the stream began, or null if the client left before anything came. A channel that ends without
 * having sent anything is an error, with the reason: apps took "200 OK" and nothing at all for a channel that plays.
 */
export async function streamLive (
  res: ServerResponse,
  open: (signal: AbortSignal) => Promise<Tuner>,
  who: { userId: string, userName: string, client: string, device?: string },
  /** Start this many bytes behind live: a second or two in hand for players without a buffer of their own */
  cushion = 0,
): Promise<number | null> {
  // Only asked what is here, as some apps do first: no channel is opened for that
  if (res.req.method === 'HEAD') {
    res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' })
    res.end()
    return null
  }
  const ctrl = new AbortController()
  res.on('close', () => ctrl.abort())
  const viewer = 'ext-' + randomBytes(4).toString('hex')
  let t: Tuner
  try {
    t = await opened(open, ctrl.signal)
  } catch (e) {
    // (nobody is there to be told, and it is no fault)
    if (ctrl.signal.aborted) return null
    throw e
  }
  if (ctrl.signal.aborted || res.destroyed) {
    // It came just as they left: the tuner sees that it has nobody
    t.removeViewer(viewer)
    return null
  }
  t.streamOpened(viewer, who)
  let began: number | null = null
  try {
    let offset = t.total > 0 ? Math.max(t.start, t.liveOffset() - cushion) : 0
    while (!ctrl.signal.aborted) {
      try {
        for await (const chunk of t.readFrom(offset, ctrl.signal)) {
          offset += chunk.length
          if (began === null) {
            began = Date.now()
            res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' })
          }
          if (!res.write(chunk)) await drained(res)
          if (ctrl.signal.aborted) break
        }
        break
      } catch (e) {
        // Fell out of the back of the buffer (a stalled player): carry on from where it starts now
        if (e instanceof BehindError) offset = e.behind
        else break
      }
    }
  } finally {
    // One connection is one viewer: gone now
    t.streamClosed(viewer)
    t.removeViewer(viewer)
    if (began !== null && !res.writableEnded) res.end()
  }
  if (began === null && !ctrl.signal.aborted && !res.destroyed) {
    throw new HttpError(503, t.error ?? 'This channel ended before anything came.')
  }
  return began
}

/**
 * The tuner. An app can't say which channel it is leaving, and may ask for the next one a moment before its last
 * connection is seen to end: the provider's only stream is then taken, by itself. So a channel that was refused at
 * once for want of a stream is asked for once more.
 */
async function opened (open: (signal: AbortSignal) => Promise<Tuner>, signal: AbortSignal): Promise<Tuner> {
  const asked = Date.now()
  try {
    return await open(signal)
  } catch (e) {
    if ((e as { code?: string }).code !== 'connection_limit' || Date.now() - asked > AT_ONCE) throw e
    await new Promise((r) => setTimeout(r, ONCE_MORE))
    if (signal.aborted) throw e
    return open(signal)
  }
}

// A provider's stream passed on to a player: HLS (its playlist rewritten so that every part comes through here
// too) and catch-up. Clients never see the provider's address.

import type { ServerResponse } from 'node:http'
import type { App } from '../app'
import { HttpError, type Ctx } from '../http/router'
import { PROVIDER, onlyPublic, shortText, upstream } from '../net/fetch'
import { isLimitStatus, limitBackoff, type Slot } from '../net/limiter'
import { ArchiveRoom } from './archiveRoom'
import { archiveEnded } from './archiveCounted'
import { countedOn } from '../import/xtream'
import { superseded } from './players'
import { headersIn, withHeaders } from '@broadcastr/core/lib/streamHeaders'
import { pipeTsFixed, pipeWeb } from './send'

/** What was asked of an archive, for the log: how long and from when, never the address (it holds the login) */
const askedOf = (url: string) => {
  const m = /\/timeshift\/[^/]+\/[^/]+\/(\d+)\/([\d:-]+)\//.exec(url)
  return m ? ` (${m[1]} minutes from ${m[2]}, its time)` : ''
}

export class StreamProxy {
  constructor (private app: App) {}

  /** The address a player is given for one of the provider's: signed, so only what the server handed out works */
  url (url: string, sourceId: string, fix = false) {
    const u = Buffer.from(url).toString('base64url')
    const sig = this.app.auth.sign(`${u}|${sourceId}|${fix ? 1 : 0}`)
    return `/api/proxy?u=${u}&src=${encodeURIComponent(sourceId)}${fix ? '&fix=1' : ''}&s=${sig}`
  }

  /** One provider slot per player using the proxy (a catch-up stream, or an HLS playlist and its segments) */
  private slots = new Map<string, {
    slot: Slot | null
    taking: Promise<Slot> | null
    /** Who it is being taken for: given up, it is no use to the next one */
    takenFor?: AbortSignal
    open: number
    hls: boolean
    sourceId: string
    userId?: string
    requests: Set<ServerResponse>
    timer?: ReturnType<typeof setTimeout>
  }>()

  /** The catch-up stream each player has open, by profile and player (`lane`) */
  private lanes = new Map<string, AbortController>()

  /**
   * A player skips, plays something else or stops: its catch-up stream ends now. Left to the browser
   * it may go on for many seconds (the player only lets go when the next piece of it arrives), and on
   * a one-stream account the provider refuses whatever comes next for as long.
   */
  endLane (userId: string, lane: string) {
    const ctrl = this.lanes.get(`${userId}:${lane}`)
    ctrl?.abort()
    return ctrl ? 1 : 0
  }

  /**
   * The proxy counts against the provider's connection limit like everything else: the player holds
   * one slot for as long as it keeps asking (an HLS stream is many short requests; they share it),
   * and an idle channel is closed to make room first, as for a movie.
   */
  private async take (
    ctx: Ctx,
    src: string,
    lane: string,
    signal: AbortSignal
  ): Promise<{ done: (wasPlaylist: boolean) => void, url: (address: string) => string, login: () => number }> {
    if (!src || !this.app.limiter.limitFor(src)) {
      return { done: () => undefined, url: (address) => address, login: () => 0 }
    }
    const key = `${ctx.user?.id ?? ctx.ip}|${src}|${lane}`
    let e = this.slots.get(key)
    if (!e) {
      e = { slot: null, taking: null, open: 0, hls: false, sourceId: src, userId: ctx.user?.id, requests: new Set() }
      this.slots.set(key, e)
    }
    const entry = e
    clearTimeout(entry.timer)
    entry.open++
    entry.requests.add(ctx.res)
    const letGo = () => {
      if (entry.open > 0) return
      entry.slot?.release()
      entry.slot = null
      if (this.slots.get(key) === entry) this.slots.delete(key)
    }
    try {
      if (!entry.slot) {
        if (!entry.taking || entry.takenFor?.aborted) {
          // (the parts of an HLS stream wait together: one that is given up must not take the others along)
          entry.takenFor = lane ? signal : undefined
          const taking = this.app.limiter.acquire(src, `${ctx.user?.name ?? 'someone'}: catch-up`, {
            timeout: 6000,
            kind: 'vod',
            signal: entry.takenFor,
          }).finally(() => { if (entry.taking === taking) entry.taking = null })
          entry.taking = taking
        }
        const got = await entry.taking
        if (entry.slot && entry.slot !== got) got.release(); else entry.slot = got
      }
    } catch (err) {
      entry.open--
      entry.requests.delete(ctx.res)
      letGo()
      throw err
    }
    let finished = false
    return {
      // Asked for with the login the player's slot is on (see Slot.url)
      url: (address) => entry.slot ? entry.slot.url(address) : address,
      login: () => entry.slot?.login ?? 0,
      done: (wasPlaylist) => {
        if (finished) return
        finished = true
        entry.requests.delete(ctx.res)
        if (wasPlaylist) entry.hls = true
        entry.open--
        if (entry.open > 0) return
        // An HLS player comes back for the next segment in a moment; a single stream is simply over
        if (entry.hls) { entry.timer = setTimeout(letGo, 5000); entry.timer.unref?.() } else letGo()
      },
    }
  }

  /** Signed proxy: HLS playlists get their URIs rewritten to come back here; TS can get its audio fixed. */
  async serve (ctx: Ctx) {
    const u = ctx.query.get('u') ?? ''
    const src = ctx.query.get('src') ?? ''
    const fix = ctx.query.get('fix') === '1'
    if (!this.app.auth.verify(`${u}|${src}|${fix ? 1 : 0}`, ctx.query.get('s') ?? '')) {
      throw new HttpError(403, 'Bad signature')
    }
    const url = Buffer.from(u, 'base64url').toString()
    const ctrl = new AbortController()
    const lane = (fix && ctx.query.get('lane')) || ''
    const who = `${ctx.user?.id}:${lane}`
    if (lane) {
      this.lanes.get(who)?.abort()
      this.lanes.set(who, ctrl)
    }
    ctrl.signal.addEventListener('abort', () => {
      if (this.lanes.get(who) === ctrl) this.lanes.delete(who)
    }, { once: true })
    ctx.res.on('close', () => ctrl.abort())
    let playlist = false
    let held: Awaited<ReturnType<StreamProxy['take']>> | undefined
    try {
      held = await this.take(ctx, src, lane, ctrl.signal)
      ctrl.signal.throwIfAborted()
      // Given back the moment it ends, not when the player has noticed
      ctrl.signal.addEventListener('abort', () => held?.done(playlist), { once: true })
      const address = held.url(url)
      const login = held.login()
      return await onlyPublic.run(!!this.app.source(src)?.publicOnly, () =>
        this.pass(ctx, address, src, fix, ctrl, login, () => { playlist = true }))
    } catch (err) {
      held?.done(playlist)
      if (!ctrl.signal.aborted) throw err
      // Nobody is waiting for this any more: no fault, and nothing for the log
      if (ctx.res.headersSent) ctx.res.end()
      else if (!ctx.res.destroyed) throw superseded()
    }
  }

  private async pass (
    ctx: Ctx,
    url: string,
    src: string,
    fix: boolean,
    ctrl: AbortController,
    login: number,
    isPlaylistSeen: () => void
  ) {
    // (as it is, not packed: fetch unpacks what it asked to have packed and still says how long the packed one
    // was, which passed on with the longer body cut a subtitle segment short)
    const headers: Record<string, string> = { 'accept-encoding': 'identity' }
    const lane = ctx.query.get('lane') ?? ''
    const room = fix
      ? new ArchiveRoom(this.app, { sourceId: src, login, userId: ctx.user?.id, lane, signal: ctrl.signal })
      : undefined
    await room?.ready()
    ctrl.signal.throwIfAborted()
    if (ctx.req.headers.range) headers.range = String(ctx.req.headers.range)
    let res = await upstream(url, { signal: ctrl.signal, headers, timeout: 20_000, who: PROVIDER })
    // A provider still counting a connection that closed a moment ago refuses this one, for a few seconds.
    // Some say so with a 403 or 404, which is worth two goes more: it may as well mean what it says. (A part of
    // an HLS stream that isn't there is simply not there.) A programme from the archive waits its turn, minutes if
    // need be: pressed again and again instead, it was refused for as long as that went on.
    const { limiter } = this.app
    let learned = false
    for (let n = 0; !res.ok; n++) {
      const full = isLimitStatus(res.status)
      const soon = fix && limiter.recentlyFreed(src, login)
      if (full && !learned) learned = limiter.refusedSoonAfterClose(src, login)
      if (n >= (full ? (room ? Infinity : 4) : soon ? 2 : 0)) break
      if (full && room) {
        const { status } = res
        res.body?.cancel().catch(() => undefined)
        if (!await room.refused(status)) {
          ctrl.signal.throwIfAborted()
          break
        }
      } else {
        res.body?.cancel().catch(() => undefined)
        await new Promise((r) => setTimeout(r, limitBackoff(n)))
      }
      ctrl.signal.throwIfAborted()
      res = await upstream(url, { signal: ctrl.signal, headers, timeout: 20_000, who: PROVIDER })
      if (res.ok && !learned) limiter.refusedSoonAfterClose(src, login)
    }
    if (res.ok) room?.came()
    const type = res.headers.get('content-type') ?? ''
    const isPlaylist = /mpegurl/i.test(type) || /\.m3u8?(\?|$)/i.test(new URL(res.url || url).pathname)
    if (isPlaylist && res.ok) {
      isPlaylistSeen()
      const text = await shortText(res, 16 << 20)
      const base = res.url || url
      // (its parts are asked for as the playlist was)
      const { headers: as } = headersIn(url)
      const part = (uri: string) => this.url(withHeaders(new URL(uri, base).href, as), src)
      const rewritten = text.split(/\r?\n/).map((line) => {
        const l = line.trim()
        if (!l) return line
        if (l.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${part(uri)}"`)
        }
        return part(l)
      }).join('\n')
      ctx.res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' })
      ctx.res.end(rewritten)
      return
    }
    if (!res.ok || !res.body) {
      if (fix) this.app.log('warn', `catch-up: the provider answered ${res.status}${askedOf(url)}`)
      ctx.res.writeHead(res.status, { 'content-type': 'text/plain' })
      ctx.res.end(`Upstream ${res.status}`)
      res.body?.cancel().catch(() => undefined)
      return
    }
    const out: Record<string, string> = {
      'content-type': type || 'application/octet-stream',
      'cache-control': 'no-store',
    }
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const v = res.headers.get(h)
      if (v && !fix) out[h] = v
    }
    ctx.res.writeHead(res.status, out)
    if (fix) {
      // (some providers count a programme for minutes after it ended: the log is told how long, and of what)
      const since = Date.now()
      ctrl.signal.addEventListener('abort', () => {
        const source = this.app.source(src)
        void archiveEnded(`${src}|${login}`, {
          counted: () => countedOn(source, login),
          inUse: () => limiter.inUse(src, login),
          log: (line) => this.app.log('info', line),
          asked: askedOf(url),
          open: Date.now() - since,
        })
      }, { once: true })
      return pipeTsFixed(res.body, ctx.res, this.app.settings.audioFix, ctrl.signal, 'catch-up')
    }
    await pipeWeb(res.body, ctx.res, () => undefined, ctrl.signal, !!out['content-length'])
  }

  /** Who is watching over one of this provider's connections (empty: somebody without a profile); none: undefined */
  watchers (sourceId: string): string[] | undefined {
    const held = [...this.slots.values()].find((p) => p.sourceId === sourceId && p.slot)
    return held && (held.userId ? [held.userId] : [])
  }

  /** Ends everything that holds a connection of this provider */
  end (sourceId: string) {
    for (const p of this.slots.values()) {
      if (p.sourceId === sourceId && p.slot) for (const res of [...p.requests]) res.destroy()
    }
  }
}

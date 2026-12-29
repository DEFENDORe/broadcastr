// Who is watching which movie, episode, recording or catch-up: what Activity shows, and how one of them is ended, by an
// admin, for a recording, or because the device it follows went on.

import type { ServerResponse } from 'node:http'
import { isOwnSource } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { HttpError, type Ctx } from '../http/router'
import type { FilmLanes } from './filmLanes'
import type { StreamProxy } from './proxy'
import type { Watched } from './tuners'
import { clientName } from './vodInfo'
import type { VodItem, VodSession } from './vodItem'

export class VodSessions {
  readonly all = new Map<string, VodSession>()
  /** Called when an outside app finishes streaming something (set by the server: watch history) */
  onAppPlay?: (
    userId: string,
    play: NonNullable<Ctx['appPlay']> & { started: number, client?: string, device?: string },
    seconds: number
  ) => void
  /** How to end an iPhone stream, by session (other players' streams are the requests they have open) */
  readonly hlsEnds = new Map<string, () => void>()
  private endTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private requests = new Map<string, Set<ServerResponse>>()

  constructor (private app: App, private films: FilmLanes, private proxy: StreamProxy) {}

  checkBlocked (ctx: Ctx, it: VodItem) {
    if (this.app.isBlocked(ctx.user?.id, it.id, ctx.device)) {
      throw new HttpError(403, 'An admin stopped this. Press play to start it again.', 'stopped')
    }
  }

  /** Something being watched over one of this provider's connections (Tuners.films) */
  watched (sourceId: string): Watched | undefined {
    const sess = [...this.all.values()].find((x) => x.sourceId === sourceId && x.open > 0)
    if (sess) {
      return { kind: 'vod', title: sess.title, itemId: sess.itemId, users: sess.userId ? [sess.userId] : [], sourceId }
    }
    const users = this.proxy.watchers(sourceId)
    return users && { kind: 'catchup', title: 'What you are watching', users, sourceId }
  }

  /** Ends what `watched` gave, for a recording */
  endWatched (w: Watched, why: string) {
    if (w.kind === 'vod') {
      // (on every device that watches it: together they may have it over the one stream)
      const all = [...this.all.values()].filter((x) =>
        x.sourceId === w.sourceId && x.itemId === w.itemId && x.open > 0)
      for (const sess of all) this.stopSession(sess.id, 'A recording', why)
      return
    }
    for (const u of w.users) {
      this.app.events.send({ type: 'stopped', kind: 'catchup', sourceId: w.sourceId, by: 'A recording', why }, u)
    }
    this.proxy.end(w.sourceId)
  }

  /**
   * The device that leads goes on to another film (`it`): what those who follow it still have open of the last one
   * ends, whichever way they play it. Each used to wait for the other: this one for the stream, they for its film.
   */
  goAlong (devices: string[], it?: VodItem) {
    this.films.goAlong(devices, it?.input)
    if (!devices.length) return
    for (const sess of [...this.all.values()]) {
      if (sess.kind !== 'vod' || !devices.includes(sess.device ?? '') || sess.itemId === it?.id) continue
      this.hlsEnds.get(sess.id)?.()
      for (const res of this.requests.get(sess.id) ?? []) if (sess.open > 0) res.destroy()
    }
  }

  /**
   * End a movie/episode stream (an admin, or a recording: `why`); its player is told not to reconnect. Only that
   * device's: another one of the profile may be playing the same film. A recording needs the stream they all play
   * it from, so then all of them are told.
   */
  stopSession (id: string, by: string, why?: string) {
    const sess = this.all.get(id)
    if (!sess) return false
    const device = why ? undefined : sess.device
    if (sess.userId) {
      this.app.blockFor(sess.userId, sess.itemId, device)
      this.app.events.send(sess.itemKind === 'catchup'
        ? { type: 'stopped', kind: 'catchup', sourceId: sess.sourceId, by, why }
        : { type: 'stopped', kind: 'vod', itemId: sess.itemId, by, why }, sess.userId, device)
    }
    // Every open request of that player for that item (range requests, the ffmpeg stream)
    for (const res of this.requests.get(id) ?? []) res.destroy()
    this.hlsEnds.get(id)?.()
    return true
  }

  /**
   * One entry per person, device and movie/episode while it plays. A player makes many requests (seeking,
   * range reads); they all count towards the same session, which ends a few seconds after the last.
   */
  session (ctx: Ctx, it: VodItem, mode: string) {
    const key = `${ctx.user?.id ?? ctx.ip}:${it.id}:${ctx.device ?? ''}`
    let s = this.all.get(key)
    if (!s) {
      s = {
        id: key,
        userId: ctx.user?.id,
        userName: ctx.user?.name,
        kind: it.local || isOwnSource(it.sourceId) ? 'library' : 'vod',
        itemKind: it.kind,
        itemId: it.id,
        sourceId: it.sourceId,
        title: it.title,
        started: Date.now(),
        mode,
        bytes: 0,
        client: clientName(ctx),
        device: ctx.device,
        open: 0,
      }
      this.all.set(key, s)
      this.app.events.send({ type: 'tuners' })
    }
    if (ctx.appPlay) s.appPlay = ctx.appPlay
    const sess = s
    sess.mode = mode
    sess.open++
    clearTimeout(this.endTimers.get(key))
    const reqs = this.requests.get(key) ?? new Set()
    reqs.add(ctx.res)
    this.requests.set(key, reqs)
    ctx.res.on('close', () => {
      reqs.delete(ctx.res)
      sess.open--
      if (sess.open <= 0) {
        const timer = setTimeout(() => {
          // (a timer that has run still holds what it was to do, and with that the whole request)
          if (this.endTimers.get(key) === timer) this.endTimers.delete(key)
          if (sess.open > 0 || this.all.get(key) !== sess) return
          this.all.delete(key)
          this.requests.delete(key)
          // Outside apps keep no history of their own: count what they streamed here
          if (sess.appPlay && sess.userId) {
            const secs = Math.round((Date.now() - 8000 - sess.started) / 1000)
            this.onAppPlay?.(
              sess.userId,
              { ...sess.appPlay, started: sess.started, client: sess.client, device: sess.device },
              secs
            )
          }
          this.app.events.send({ type: 'tuners' })
        }, 8000)
        timer.unref?.()
        this.endTimers.set(key, timer)
      }
    })
    return sess
  }
}

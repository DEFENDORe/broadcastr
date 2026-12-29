// What is recorded after it was on, from the provider's archive: programmes somebody asked for when they were over,
// and those whose recording came to nothing or to a part. When to begin and what to do after a failure is here; how
// one is fetched is in archive.ts.

import type { Channel, Schedule } from '@broadcastr/core/types'
import { DAY, MINUTE } from '@broadcastr/core/lib/util'
import { archiveDays, canCatchup } from '@broadcastr/core/lib/catchup'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import { HttpError } from '../http/router'
import { ARCHIVE_QUIET, type ArchiveCopies, type Outcome } from './archive'
import type { Recorder } from './recorder'
import type { Scheduler } from './scheduler'

/** Failed to come out of the archive: tried again after these many times the usual wait, then given up */
const ARCHIVE_AGAIN = [1, 5, 15, 60]
/** A provider's archive is this far behind what is on */
const ARCHIVE_BEHIND = Math.min(MINUTE, ARCHIVE_QUIET)

export class Afterwards {
  constructor (
    private app: App,
    private queries: Queries,
    private recorder: Recorder,
    private archive: ArchiveCopies,
    private scheduler: Scheduler
  ) {}

  /** Will the provider's archive have a programme that began then, once it is over? In any version of the channel */
  inArchive (ch: Channel | undefined, start: number) {
    const days = ch ? archiveDays(this.queries.versions.withArchive(ch)) : 0
    return days > 0 && start > Date.now() - days * DAY
  }

  /** It has been shown already: puts it on the list of what to fetch from the provider's archive */
  book (id: string, userId: string, ch: Channel, p: {
    start: number
    stop: number
    title: string
    sub?: string
  }): Schedule {
    if (!canCatchup(this.queries.versions.withArchive(ch), p.start)) {
      throw new HttpError(400, `${p.title} is not in your provider's catch-up archive.`)
    }
    if (this.recorder.list().some((r) => r.archive && r.channelId === ch.id && r.programmeStart === p.start)) {
      throw new HttpError(409, `${p.title} is already under Recordings.`)
    }
    const guide = ch.epgKey ? this.queries.programmes.current(ch.epgKey, p.start + MINUTE) : undefined
    const s: Schedule = {
      id,
      kind: 'record',
      archive: true,
      channelId: ch.id,
      channelName: ch.name,
      title: p.title,
      sub: p.sub ?? guide?.sub ?? guide?.ep,
      desc: guide?.desc,
      start: p.start,
      stop: p.stop,
      status: 'pending',
      userId,
    }
    this.scheduler.save(s)
    this.fetch()
    return s
  }

  /**
   * A recording came to nothing, or to a part (`part`) of the programme: it is fetched from the
   * provider's archive once the programme is over. False: this channel has none. `knows`: who needs no telling.
   */
  rescue (s: Schedule, why: string, part = false, knows?: string): boolean {
    const ch = this.queries.channel(s.channelId)
    if (!ch || !this.inArchive(ch, s.start)) return false
    const guide = ch.epgKey ? this.queries.programmes.current(ch.epgKey, s.start + MINUTE) : undefined
    this.scheduler.save({
      ...s, status: 'pending', archive: true, instead: why, sub: s.sub ?? guide?.sub ?? guide?.ep, desc: guide?.desc,
      error: undefined,
    })
    this.app.log(
      'info',
      `${s.title}: ${part ? 'only a part was recorded' : 'not recorded'} (${why}) It is fetched from catch-up.`
    )
    if (knows !== s.userId) {
      this.app.phone?.tell({
        kind: 'failed',
        title: `${part ? 'Only part was recorded' : 'Not recorded yet'}: ${s.title}`,
        text: `${s.channelName}. ${why} It is saved from catch-up instead.`,
      }, s.userId)
    }
    return true
  }

  /**
   * Begins fetching what is wanted from the providers' archives, one at a time for each, where that is in
   * nobody's way
   */
  fetch () {
    const now = Date.now()
    for (const s of this.scheduler.list()) {
      if (!s.archive || s.status !== 'pending') continue
      // (the extra minutes have to be in the archive too)
      const pad = this.scheduler.pads(s)
      if (now < s.stop + pad.after + ARCHIVE_BEHIND || now < (s.retryAt ?? 0)) continue
      const booked = this.queries.channel(s.channelId)
      const ch = booked && this.queries.versions.withArchive(booked)
      if (!ch || !canCatchup(ch, s.start, now)) {
        this.archive.drop(s.id)
        this.lost(s, ch ? "It is no longer in your provider's archive." : 'The channel is no longer there.')
        continue
      }
      if (!this.archive.free(ch.sourceId) || this.scheduler.recordsSoon(ch.sourceId, now)) continue
      this.scheduler.save({ ...s, status: 'active', error: undefined, retryAt: undefined })
      this.archive.start(s, ch, pad, (o) => this.ended(s.id, o))
    }
  }

  private ended (id: string, o: Outcome) {
    const s = this.scheduler.get(id)
    if (!s) return
    if (o.end === 'done') {
      this.scheduler.save({ ...s, status: 'done', error: o.error, ended: Date.now() })
      if (o.whole) this.replaceParts(s)
      if (s.ruleId) this.scheduler.rules.recorded(s.ruleId)
      return
    }
    if (o.end === 'waits') {
      this.scheduler.save({ ...s, status: 'pending', retryAt: Date.now() + ARCHIVE_QUIET })
      return
    }
    const tries = (s.tries ?? 0) + 1
    const wait = ARCHIVE_AGAIN[tries - 1]
    this.app.log('warn', `saving ${s.title} from catch-up: ${o.error}`)
    if (o.final || !wait) {
      this.archive.drop(id)
      this.lost(s, o.error)
      return
    }
    this.scheduler.save({
      ...s,
      status: 'pending',
      tries,
      retryAt: Date.now() + wait * ARCHIVE_QUIET,
      error: `${o.error} It is tried again later.`,
    })
  }

  /**
   * The whole programme has come from the archive: the parts recorded at the time go, unless somebody has begun
   * or renamed one
   */
  private replaceParts (s: Schedule) {
    for (const r of this.recorder.list()) {
      if (r.scheduleId !== s.id || r.archive || !(r.missing || r.status === 'failed')) continue
      const begun = this.app.db.get(
        'SELECT 1 FROM plays WHERE item_id = ? UNION SELECT 1 FROM progress WHERE item_id = ?',
        r.id, r.id
      )
      if (!begun && r.title === s.title) this.recorder.delete(r.id)
    }
  }

  private lost (s: Schedule, why: string) {
    this.scheduler.save({ ...s, status: 'failed', error: why, ended: Date.now() })
    this.scheduler.lost(s, why)
  }
}

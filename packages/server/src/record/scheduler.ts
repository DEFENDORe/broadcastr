// Reminders and scheduled recordings (series rules, which book recordings, are in rules.ts). Runs on the
// server, so recordings happen with every client closed and reminders reach whichever device you have open.

import type { Channel, ClashWith, RecordingCheck, Schedule, Recording } from '@broadcastr/core/types'
import { DAY, MINUTE, HOUR } from '@broadcastr/core/lib/util'
import { archiveDays, canCatchup } from '@broadcastr/core/lib/catchup'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import { LONGEST, type Recorder } from './recorder'
import type { Tuners } from '../stream/tuners'
import { ARCHIVE_QUIET, type ArchiveCopies, type Outcome } from './archive'
import { clashesWith, scheduleId, type Booking } from './clashes'
import { LOOK_WITHIN, findAgain, subOf } from './follow'
import { SeriesRules } from './rules'
import { normTitle, sameThing, type Showing } from './titles'
import { HttpError } from '../http/router'

/** How often it looks whether something is due (overridable for tests) */
const EVERY = Number(process.env.BROADCASTR_SCHEDULER_SECONDS || 10) * 1000
/** Whoever is watching is asked this long before a recording takes their stream… (ms) */
const ASK_BEFORE = 60_000
/** …and has at least this long to answer, as long as the programme hasn't begun */
const TO_ANSWER = 30_000
/** A reminder goes to a phone this long before the programme */
const PHONE_BEFORE = 5 * MINUTE
/** Nothing is fetched from the archive this long before a recording on the same provider */
const BEFORE_RECORDING = 5 * MINUTE
/** Failed to come out of the archive: tried again after these many times the usual wait, then given up */
const ARCHIVE_AGAIN = [1, 5, 15, 60]
/** A provider's archive is this far behind what is on */
const ARCHIVE_BEHIND = Math.min(MINUTE, ARCHIVE_QUIET)

/** What it is stored under. Reminders are personal. */
const idFor = (kind: Schedule['kind'], channelId: string, start: number, userId?: string) =>
  scheduleId(channelId, start, kind) + (kind === 'remind' ? ':' + userId : '')
/** Booked, or being made */
export const isOn = (s: Schedule | undefined) => s?.status === 'pending' || s?.status === 'active'

/** A recording that is booked or being made, with its names for showing */
type Booked = Booking & ClashWith

export class Scheduler {
  readonly rules: SeriesRules
  private timer: ReturnType<typeof setInterval>
  private rulesTimer: ReturnType<typeof setInterval>

  constructor (
    private app: App,
    private queries: Queries,
    private recorder: Recorder,
    private tuners: Tuners,
    private archive: ArchiveCopies
  ) {
    this.rules = new SeriesRules(app, queries, recorder, this)
    // What was running when the server stopped gets another go (`tick` sees to those that are over by now)
    for (const s of this.list().filter((x) => x.status === 'active')) this.save({ ...s, status: 'pending' })
    this.timer = setInterval(() => { this.tick().catch((e) => app.log('warn', 'scheduler: ' + e)) }, EVERY)
    this.rulesTimer = setInterval(() => {
      try { this.rules.apply() } catch (e) { app.log('warn', 'rules: ' + e) }
    }, HOUR)
    this.timer.unref?.(); this.rulesTimer.unref?.()
    setTimeout(() => { void this.tick(); this.rules.apply() }, 3000).unref?.()
  }

  private get db () { return this.app.db }

  list (): Schedule[] { return this.db.docs<Schedule>('schedules').all('ORDER BY start') }
  get (id: string) { return this.db.docs<Schedule>('schedules').get(id) }
  save (s: Schedule) {
    this.put(s)
    this.app.changed(['schedules'])
  }
  /** Written down, with nobody told: for several at once (`guideRead`), which are told of together */
  private put (s: Schedule) {
    this.db.run(
      'INSERT OR REPLACE INTO schedules (id, data, start, status) VALUES (?, ?, ?, ?)',
      s.id, JSON.stringify(s), s.start, s.status
    )
  }

  /** Reminders are personal; recordings are shared by everyone. */
  forUser (userId: string): Schedule[] { 
    const all = this.list()
    const book = this.booked(all)
    return all.filter((s) => s.kind === 'record' || s.userId === userId).map((s) => {
      if (s.archive) return { ...s, percent: this.archive.percent(s.id) }
      const clash = s.kind === 'record' && s.status === 'pending' ? this.clashes(s, book) : []
      return clash.length ? { ...s, clash, catchup: this.inArchive(this.queries.channel(s.channelId), s.start) } : s
    })
  }

  /** Will the provider's archive have a programme that began then, once it is over? In any version of the channel */
  private inArchive (ch: Channel | undefined, start: number) {
    const days = ch ? archiveDays(this.queries.withArchive(ch)) : 0
    return days > 0 && start > Date.now() - days * DAY
  }

  // ---------------------------------------------------------------- more recordings than streams

  /** Every recording that is booked or being made, by provider */
  booked (schedules = this.list()): Map<string, Booked[]> {
    const out = new Map<string, Booked[]>()
    const add = (sourceId: string, b: Booked) => {
      const l = out.get(sourceId)
      if (l) l.push(b); else out.set(sourceId, [b])
    }
    const sources = new Map<string, string | undefined>()
    const sourceOf = (id: string) => {
      if (!sources.has(id)) sources.set(id, this.queries.channel(id)?.sourceId)
      return sources.get(id)
    }
    for (const { sourceId, ...b } of this.recorder.bookings()) add(sourceId, b)
    for (const s of schedules) {
      if (s.kind !== 'record' || s.status !== 'pending' || s.archive || s.stop < Date.now()) continue
      const sourceId = sourceOf(s.channelId)
      if (sourceId) {
        add(sourceId, {
          id: s.id,
          channelId: s.channelId,
          title: s.title,
          channelName: s.channelName,
          start: s.start,
          stop: s.stop,
        })
      }
    }
    return out
  }

  clashes (want: Booking, book = this.booked()): ClashWith[] {
    const sourceId = this.queries.channel(want.channelId)?.sourceId
    if (!sourceId) return []
    const others = book.get(sourceId) ?? []
    return (clashesWith(want, others, this.app.limiter.limitFor(sourceId)) as Booked[])
      .map(({ id, channelId, title, channelName, start, stop }) => ({
        // (only a booked one is saved from the archive by itself)
        id,
        title,
        channelName,
        start,
        stop,
        catchup: id.startsWith('record:') && this.inArchive(this.queries.channel(channelId), start),
      }))
  }

  /**
   * Another showing of the same thing that clashes with nothing: on the same channel if there is one (`here`:
   * only there)
   */
  otherShowing (ch: Channel, p: Showing, book: Map<string, Booked[]>, here = false): RecordingCheck['later'] {
    const guide = ch.epgKey ? this.queries.current(ch.epgKey, p.start + MINUTE) : undefined
    const want = guide && normTitle(guide.title) === normTitle(p.title) ? guide : p
    const soon = Date.now() + 2 * MINUTE
    const free = this.rules.upcoming({ title: p.title, newOnly: false }, 300)
      .filter((x) => x.p.start > soon && x.p.start !== p.start && sameThing(want, x.p))
      .filter((x) => !this.clashes({ id: '', channelId: x.channel.id, start: x.p.start, stop: x.p.stop }, book).length)
    const best = free.find((x) => x.p.epgKey === ch.epgKey) ?? (here ? undefined : free[0])
    if (!best) return undefined
    const { p: q, channel } = best
    const same = q.epgKey === ch.epgKey ? ch : channel
    return {
      channelId: same.id,
      channelName: same.name,
      start: q.start,
      stop: q.stop,
      title: q.title,
      sub: q.ep ?? q.sub,
    }
  }

  /** What recording this would run into, and when else it is on. `now`: it would start at once. */
  check (ch: Channel, p: Showing, now = false): RecordingCheck {
    const book = this.booked()
    const clashes = this.clashes(
      { id: scheduleId(ch.id, p.start, 'record'), channelId: ch.id, start: p.start, stop: p.stop },
      book
    )
    return {
      limit: this.app.limiter.limitFor(ch.sourceId),
      clashes,
      catchup: this.inArchive(ch, p.start),
      later: clashes.length ? this.otherShowing(ch, p, book) : undefined,
      stops: now && this.app.settings.recordingsPreempt ? this.tuners.inTheWay(ch)?.title : undefined,
    }
  }

  /**
   * Whether the other recordings leave a stream for this one. Only the extra minutes after a programme
   * left on one of them? It ends now, for this one to begin. (The extra minutes before are simply
   * waited out. Without this, two programmes in a row on different channels clashed on an account
   * with one stream, and the second was lost altogether.)
   */
  private makesRoom (s: Schedule, ch: Channel): boolean {
    const limit = this.app.limiter.limitFor(ch.sourceId)
    const busy = this.recorder.bookings().filter((b) => b.sourceId === ch.sourceId)
    const channels = new Set(busy.map((b) => b.channelId))
    if (!limit || channels.has(ch.id) || channels.size < limit) return true
    const now = Date.now()
    if (now < s.start) return false
    const over = [...channels].find((id) => busy.every((b) => b.channelId !== id || b.stop <= now))
    if (!over) return false
    for (const b of busy) if (b.channelId === over) this.recorder.stop(b.recording)
    return true
  }

  /** Who has been asked about which recording, and since when; which ones somebody agreed to */
  private asked = new Map<string, { users: Set<string>, at: number, agreed?: boolean }>()

  /**
   * A recording is about to need the stream somebody is watching: they are asked first. Returns
   * whether it may go ahead now.
   */
  private mayTake (s: Schedule, ch: Channel, startsAt: number): boolean {
    const { recordingsPreempt } = this.app.settings
    const watching = this.tuners.inTheWay(ch)
    if (!watching) return true
    const ask = this.asked.get(s.id) ?? { users: new Set<string>(), at: 0 }
    this.asked.set(s.id, ask)
    const now = Date.now()
    if (ask.agreed) {
      if (now >= startsAt) this.tuners.makeWay(ch, s.title)
      return true
    }
    for (const u of watching.users) {
      if (ask.users.has(u)) continue
      ask.users.add(u)
      ask.at = now
      const at = Math.max(startsAt, Math.min(now + TO_ANSWER, s.start))
      this.app.events.send(
        {
          type: 'takeover',
          scheduleId: s.id,
          title: s.title,
          channelName: s.channelName,
          start: s.start,
          at,
          goesAhead: recordingsPreempt,
          catchup: this.inArchive(ch, s.start),
          watching,
        },
        u
      )
    }
    return recordingsPreempt && (now >= s.start || now - ask.at >= TO_ANSWER)
  }

  /** Somebody watching answered: the recording may have the stream, or they would rather keep watching */
  answer (id: string, record: boolean, by: {
    id: string
    name: string
  }): { later?: RecordingCheck['later'], catchup?: boolean } {
    const s = this.get(id)
    const ask = this.asked.get(id)
    // Only whoever was asked has a say. (Anybody could have somebody else's recording missed here, or let it take
    // the stream of a person who was never asked.)
    if (!s || s.kind !== 'record' || s.status !== 'pending' || !ask?.users.has(by.id)) return {}
    if (record) {
      ask.agreed = true
      void this.tick()
      return {}
    }
    const why = `${by.name} chose to keep watching something else.`
    if (this.rescue(s, why, false, by.id)) return { catchup: true }
    this.save({ ...s, status: 'missed', error: why })
    if (by.id !== s.userId) this.lost(s, why)
    const ch = this.queries.channel(s.channelId)
    return { later: ch && this.otherShowing(ch, s, this.booked()) }
  }

  /** It has to wait: says so on the list of what's coming up */
  private waits (s: Schedule, why: string) {
    if (Date.now() >= s.start && s.error !== why) this.save({ ...s, error: why })
  }

  /**
   * Sets a reminder or a recording, or takes it off if it is set. `on`: it is to be set, whatever it is now. (One
   * that is done with, stopped or missed, isn't set any more: asking for it is asking for it again.)
   */
  toggle (userId: string, kind: 'remind' | 'record', ch: Channel, p: {
    start: number
    stop: number
    title: string
    sub?: string
  }, on = false): { on: boolean, schedule?: Schedule } {
    const past = p.stop <= Date.now()
    const id = idFor(kind, ch.id, p.start, userId)
    const existing = this.get(id)
    if (existing && isOn(existing) && on) return { on: true, schedule: existing }
    if (existing && (isOn(existing) || (past && kind === 'remind'))) {
      this.takeOff(id)
      return { on: false }
    }
    if (past && kind === 'record') return { on: true, schedule: this.fromArchive(id, userId, ch, p) }
    const guide = kind === 'record' && ch.epgKey ? this.queries.current(ch.epgKey, p.start + MINUTE) : undefined
    const rule = kind === 'record' ? this.rules.takeBack(id, p.title, [guide?.ep, guide?.sub, p.sub]) : undefined
    const s: Schedule = {
      id,
      kind,
      channelId: ch.id,
      channelName: ch.name,
      title: p.title,
      sub: rule?.sub ?? p.sub,
      start: p.start,
      stop: p.stop,
      status: 'pending',
      userId,
      ruleId: rule?.ruleId,
    }
    this.save(s)
    // Already on: start now
    if (p.start <= Date.now() && p.stop > Date.now()) void this.tick()
    return { on: true, schedule: s }
  }

  /** It has been shown already: puts it on the list of what to fetch from the provider's archive */
  private fromArchive (id: string, userId: string, ch: Channel, p: {
    start: number
    stop: number
    title: string
    sub?: string
  }): Schedule {
    if (!canCatchup(this.queries.withArchive(ch), p.start)) throw new HttpError(400, `${p.title} is not in your provider's catch-up archive.`)
    if (this.recorder.list().some((r) => r.archive && r.channelId === ch.id && r.programmeStart === p.start)) {
      throw new HttpError(409, `${p.title} is already under Recordings.`)
    }
    const guide = ch.epgKey ? this.queries.current(ch.epgKey, p.start + MINUTE) : undefined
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
    this.save(s)
    this.saveFromArchive()
    return s
  }

  /**
   * Somebody takes it off. What a series rule booked stays off: the rule doesn't book it again, at this time
   * (`showing`: it is only in the way of something else) or at any other.
   */
  takeOff (id: string, showing = false) {
    const s = this.get(id)
    if (s?.ruleId && s.kind === 'record') this.rules.skip(s, showing)
    this.cancel(id)
  }

  /** Off the schedule, for whatever reason (see takeOff) */
  cancel (id: string) {
    const s = this.get(id)
    if (!s) return
    if (s.archive) this.archive.drop(id)
    if (s.status === 'active') {
      const rec = this.recorder.list().find((r) => r.scheduleId === id && r.status === 'recording')
      if (rec) this.recorder.stop(rec.id, true)
    }
    this.db.run('DELETE FROM schedules WHERE id = ?', id)
    this.app.changed(['schedules'])
  }

  /** Turn a reminder into a recording or back */
  swap (userId: string, id: string) {
    const s = this.get(id)
    if (!s || s.status !== 'pending' || s.archive) throw new HttpError(400, 'Only upcoming items can be changed.')
    const ch = this.queries.channel(s.channelId)
    if (!ch) throw new HttpError(404, 'The channel no longer exists.')
    this.takeOff(id)
    return this.toggle(userId, s.kind === 'remind' ? 'record' : 'remind', ch, s, true)
  }

  /** Bookings that couldn't be looked up in a guide: the log says so once for each, not with every guide */
  private unread = new Set<string>()

  /** A guide was read: what is booked goes to where its programme is now, and the rules look for new showings */
  guideRead () {
    const now = Date.now()
    const moves: { s: Schedule, to: Schedule }[] = []
    for (const s of this.list()) {
      if (s.status !== 'pending' || s.archive || s.start <= now) continue
      // One at a time: a booking that can't be read must not keep all the others where they were
      try {
        const key = this.queries.channel(s.channelId)?.epgKey
        if (!key) continue
        const found = findAgain(s, this.queries.between(key, s.start - LOOK_WITHIN, s.start + LOOK_WITHIN), now)
        // (not on any more: a rule looks for another showing; what somebody set by hand is left as it is)
        if (found === 'gone' && s.ruleId) this.cancel(s.id)
        if (!found || found === 'gone') continue
        const { start, stop } = found
        const to = { ...s, id: idFor(s.kind, s.channelId, start, s.userId), start, stop, sub: subOf(s, found) }
        if (start !== s.start) { delete to.told; delete to.error }
        if (start !== s.start || stop !== s.stop || to.sub !== s.sub) moves.push({ s, to })
      } catch (e) {
        if (!this.unread.has(s.id)) {
          this.app.log('warn', `booking ${s.id} could not be looked up in the guide: ${(e as Error).message}`)
        }
        this.unread.add(s.id)
      }
    }
    if (moves.length) {
      try {
        // All of them leave before any arrives: an hour later may be where the next one was. And all of them move
        // or none does: were one not written (a full disk), those after it would be gone from where they were
        const moved = this.db.tx(() => {
          for (const { s } of moves) this.db.run('DELETE FROM schedules WHERE id = ?', s.id)
          return moves.filter(({ to }) => {
            if (isOn(this.get(to.id))) return false
            this.put(to)
            return true
          })
        })
        for (const { s, to } of moved) {
          if (to.start !== s.start) {
            this.app.log('info', `${s.title} is on at another time: what was booked goes with it`)
          }
        }
        this.app.changed(['schedules'])
      } catch (e) {
        // (they are where they were, and are looked up again with the next guide)
        this.app.log('warn', `what is booked could not go with the guide: ${(e as Error).message}`)
      }
    }
    this.rules.apply()
  }

  clearFinished (userId: string) {
    for (const s of this.forUser(userId)) {
      if (s.status !== 'pending' && s.status !== 'active') this.db.run('DELETE FROM schedules WHERE id = ?', s.id)
    }
    this.app.changed(['schedules'])
  }

  private async fire (s: Schedule) {
    const ch = this.queries.channel(s.channelId)
    if (!ch) {
      this.save({ ...s, status: 'failed', error: 'Channel no longer exists' })
      if (s.kind === 'record') this.lost(s, 'The channel is no longer there.')
      return
    }
    if (s.kind === 'remind') {
      this.save({ ...s, status: 'done' })
      this.app.events.send(
        { type: 'reminder', scheduleId: s.id, title: s.title, channelId: ch.id, channelName: ch.name, start: s.start },
        s.userId
      )
      return
    }
    const pad = this.pads(s)
    this.save({ ...s, status: 'active', error: undefined })
    try {
      const p = ch.epgKey ? this.queries.current(ch.epgKey, s.start + 60_000) : undefined
      const rec = await this.recorder.start(ch, {
        title: s.title,
        sub: s.sub ?? p?.sub ?? p?.ep,
        desc: p?.desc,
        // (a programme the guide has end weeks from now, a wrong year or a placeholder, is recorded for a day
        // and not until the disk is full)
        until: Math.min(s.stop, s.start + LONGEST) + pad.after,
        from: s.start - pad.before,
        userId: s.userId,
        scheduleId: s.id,
        ruleId: s.ruleId,
        programmeStart: s.start,
        programmeStop: s.stop,
        onDone: (made, { ok, byHand, final, deleted }) => {
          const cur = this.get(s.id)
          if (!cur) return false
          if (deleted) { this.takeOff(s.id); return true }
          const why = ok ? (made.missing ? this.partOf(made) : '') : made.error ?? 'Nothing came in.'
          if (why && !byHand && !final && this.rescue(cur, why, ok)) return true
          this.save({ ...cur, status: ok ? 'done' : 'failed', error: made.error ?? (why || undefined) })
          if (ok && s.ruleId) this.rules.recorded(s.ruleId)
          return false
        },
      })
      // Cancelled while it waited for the provider
      if (!this.get(s.id)) this.recorder.stop(rec.id)
    } catch (e) {
      const msg = (e as Error).message
      // No stream free after all: recorded from when there is one, if that is before it ends
      if ((e as { code?: string }).code === 'connection_limit' && s.stop > Date.now() + MINUTE) {
        if (this.get(s.id)) this.save({ ...s, status: 'pending', error: msg })
        return
      }
      if (!this.get(s.id)) return
      if (this.rescue(s, msg)) return
      this.save({ ...s, status: 'failed', error: msg })
      this.app.toast(`Couldn't record ${s.title}: ${msg}`, 'error')
      this.lost(s, msg)
    }
  }

  /** The extra time before and after a programme */
  private pads (s: Schedule): { before: number, after: number } {
    const rule = s.ruleId ? this.rules.get(s.ruleId) : undefined
    const pad = this.app.settings.recordPaddingMinutes * MINUTE
    return rule ? { before: rule.padBefore * MINUTE, after: rule.padAfter * MINUTE } : { before: pad, after: pad }
  }

  private partOf (r: Recording) {
    const missing = Math.max(1, Math.floor((r.missing ?? 0) * 1000 / MINUTE))
    return `${missing} of its ${Math.round((r.programmeStop! - r.programmeStart!) / MINUTE)} minutes ${missing === 1 ? 'is' : 'are'} missing.`
  }

  /**
   * A recording came to nothing, or to a part (`part`) of the programme: it is fetched from the
   * provider's archive once the programme is over. False: this channel has none. `knows`: who needs no telling.
   */
  private rescue (s: Schedule, why: string, part = false, knows?: string): boolean {
    const ch = this.queries.channel(s.channelId)
    if (!ch || !this.inArchive(ch, s.start)) return false
    const guide = ch.epgKey ? this.queries.current(ch.epgKey, s.start + MINUTE) : undefined
    this.save({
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

  /** What was recorded of it when it was on (a restart of the server makes it more than one) */
  private made (id: string) {
    return this.recorder.list().filter((r) => r.scheduleId === id && r.status === 'done' && !r.archive)
  }

  /** A programme is over and its recording isn't running */
  private over (s: Schedule) {
    const made = this.made(s.id)
    const whole = made.some((r) => !r.missing)
    const why = made.length ? this.partOf(made.reduce((a, b) => (a.missing ?? 0) < (b.missing ?? 0) ? a : b))
      : s.error ? 'Your provider had no stream free for it.' : 'The server was not running at the time.'
    if (!whole && this.rescue(s, why, made.length > 0)) return
    if (made.length) { this.save({ ...s, status: 'done', error: whole ? undefined : why }); return }
    this.save({ ...s, status: 'missed', error: why })
    this.lost(s, why)
  }

  /** A recording that won't be there: whoever booked it hears of it on their phone */
  private lost (s: Schedule, why: string) {
    const title = `${this.made(s.id).length ? 'Only part was recorded' : 'Not recorded'}: ${s.title}`
    this.app.phone?.tell({ kind: 'failed', title, text: `${s.channelName}. ${why}` }, s.userId)
  }

  /** On a phone a reminder comes earlier than on the screen: you may have to find a seat first */
  private remindPhone (s: Schedule, now: number) {
    if (s.told || s.start - PHONE_BEFORE > now || s.stop < now || !this.app.phone?.wants(s.userId, 'reminder')) return
    s.told = true
    this.save(s)
    const minutes = Math.round((s.start - now) / MINUTE)
    const when = minutes > 1 ? `Starts in ${minutes} minutes` : now < s.start ? 'Starts now' : 'On now'
    this.app.phone.tell({ kind: 'reminder', title: s.title, text: `${when} on ${s.channelName}.` }, s.userId)
  }

  /**
   * Begins fetching what is wanted from the providers' archives, one at a time for each, where that is in
   * nobody's way
   */
  private saveFromArchive () {
    const now = Date.now()
    for (const s of this.list()) {
      if (!s.archive || s.status !== 'pending') continue
      // (the extra minutes have to be in the archive too)
      const pad = this.pads(s)
      if (now < s.stop + pad.after + ARCHIVE_BEHIND || now < (s.retryAt ?? 0)) continue
      const booked = this.queries.channel(s.channelId)
      const ch = booked && this.queries.withArchive(booked)
      if (!ch || !canCatchup(ch, s.start, now)) {
        this.archive.drop(s.id)
        this.archiveLost(s, ch ? "It is no longer in your provider's archive." : 'The channel is no longer there.')
        continue
      }
      if (!this.archive.free(ch.sourceId) || this.recordsSoon(ch.sourceId, now)) continue
      this.save({ ...s, status: 'active', error: undefined, retryAt: undefined })
      this.archive.start(s, ch, pad, (o) => this.archiveEnded(s.id, o))
    }
  }

  /** Does a recording need this source's last stream shortly? */
  recordsSoon (sourceId: string, now: number) {
    const limit = this.app.limiter.limitFor(sourceId)
    if (!limit) return false
    const soon = (this.booked().get(sourceId) ?? []).filter((b) => b.start > now && b.start < now + BEFORE_RECORDING)
    return new Set(soon.map((b) => b.channelId)).size + this.app.limiter.inUse(sourceId) >= limit
  }

  private archiveEnded (id: string, o: Outcome) {
    const s = this.get(id)
    if (!s) return
    if (o.end === 'done') {
      this.save({ ...s, status: 'done', error: o.error, ended: Date.now() })
      if (o.whole) this.replaceParts(s)
      if (s.ruleId) this.rules.recorded(s.ruleId)
      return
    }
    if (o.end === 'waits') { this.save({ ...s, status: 'pending', retryAt: Date.now() + ARCHIVE_QUIET }); return }
    const tries = (s.tries ?? 0) + 1
    const wait = ARCHIVE_AGAIN[tries - 1]
    this.app.log('warn', `saving ${s.title} from catch-up: ${o.error}`)
    if (o.final || !wait) {
      this.archive.drop(id)
      this.archiveLost(s, o.error)
      return
    }
    this.save({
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
      const begun = this.db.get(
        'SELECT 1 FROM plays WHERE item_id = ? UNION SELECT 1 FROM progress WHERE item_id = ?',
        r.id, r.id
      )
      if (!begun && r.title === s.title) this.recorder.delete(r.id)
    }
  }

  private archiveLost (s: Schedule, why: string) {
    this.save({ ...s, status: 'failed', error: why, ended: Date.now() })
    this.lost(s, why)
  }

  async tick () {
    const now = Date.now()
    const startsAtOf = (s: Schedule) => s.start - (s.kind === 'remind' ? 30_000 : this.pads(s).before)
    const due: { id: string, start: number, again: boolean }[] = []
    for (const s of this.list()) {
      if (s.status !== 'pending' || s.archive) continue
      if (s.kind === 'remind') this.remindPhone(s, now)
      if (startsAtOf(s) - (s.kind === 'record' ? ASK_BEFORE : 0) > now) continue
      due.push({
        id: s.id,
        start: s.start,
        again: s.kind === 'record' && this.inArchive(this.queries.channel(s.channelId), s.start),
      })
    }
    // Two at the same time and one stream: the one that can't be had from the archive afterwards goes first
    due.sort((a, b) => a.start - b.start || Number(a.again) - Number(b.again))
    for (const { id } of due) {
      // (cancelled or answered while the one before it was begun?)
      const s = this.get(id)
      if (s?.status !== 'pending' || s.archive) continue
      if (s.stop < now) {
        if (s.kind === 'record') this.over(s); else this.save({ ...s, status: 'missed' })
        continue
      }
      const startsAt = startsAtOf(s)
      const ch = s.kind === 'record' ? this.queries.channel(s.channelId) : undefined
      if (ch) {
        if (!this.makesRoom(s, ch)) {
          this.waits(s, "Waiting for a free stream: another recording is using your provider's.")
          continue
        }
        if (!this.mayTake(s, ch, startsAt)) {
          this.waits(s, "Waiting for a free stream: someone is watching on your provider's.")
          continue
        }
      }
      if (startsAt > now) continue
      await this.fire(s)
    }
    for (const id of this.asked.keys()) if (this.get(id)?.status !== 'pending') this.asked.delete(id)
    this.saveFromArchive()
    // Finished items fade out after a day
    for (const s of this.list()) {
      if (
        (s.status === 'done' || s.status === 'missed' || s.status === 'failed')
        && (s.ended ?? s.stop) < now - 26 * HOUR
      ) {
        this.db.run('DELETE FROM schedules WHERE id = ?', s.id)
      }
    }
  }

  close () { clearInterval(this.timer); clearInterval(this.rulesTimer) }
}

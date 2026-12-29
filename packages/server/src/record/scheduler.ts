// Reminders and scheduled recordings (series rules, which book recordings, are in rules.ts). Runs on the
// server, so recordings happen with every client closed and reminders reach whichever device you have open.

import type { Channel, Programme, Schedule, Recording } from '@broadcastr/core/types'
import { MINUTE, HOUR } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { fitFor } from '../data/parental'
import type { Queries } from '../data/queries'
import { LONGEST, missingFromAll, type Recorder } from './recorder'
import type { Tuners } from '../stream/tuners'
import { Afterwards } from './afterwards'
import type { ArchiveCopies } from './archive'
import { scheduleId } from './clashes'
import { LOOK_WITHIN, findAgain, subOf } from './follow'
import { SeriesRules } from './rules'
import { Sharing } from './sharing'
import { mostlyTogether, normTitle } from './titles'
import { HttpError } from '../http/router'

/** How often it looks whether something is due (overridable for tests) */
const EVERY = Number(process.env.BROADCASTR_SCHEDULER_SECONDS || 10) * 1000
/** Whoever is watching is asked this long before a recording takes their stream (ms) */
const ASK_BEFORE = 60_000
/** A reminder goes to a phone this long before the programme */
const PHONE_BEFORE = 5 * MINUTE
/** Nothing is fetched from the archive this long before a recording on the same provider */
const BEFORE_RECORDING = 5 * MINUTE

/** What it is stored under. Reminders are personal. */
const idFor = (kind: Schedule['kind'], channelId: string, start: number, userId?: string) =>
  scheduleId(channelId, start, kind) + (kind === 'remind' ? ':' + userId : '')
/** Booked, or being made */
export const isOn = (s: Schedule | undefined) => s?.status === 'pending' || s?.status === 'active'

/** `from`: somebody wanted it from this moment on, not from its beginning (stored, for a restart) */
type Begun = Schedule & { from?: number }
/** Whoever is asking: a kids profile hears nothing of what is in a category for adults */
export type Who = { id: string, kids?: boolean }

export class Scheduler {
  readonly rules: SeriesRules
  /** Recordings that are in each other's way, or in somebody else's */
  readonly sharing: Sharing
  /** What is fetched from the archive once it is over */
  readonly later: Afterwards
  private timer: ReturnType<typeof setInterval>
  private rulesTimer: ReturnType<typeof setInterval>
  private first: ReturnType<typeof setTimeout>
  /** For what begins before the next look */
  private next: ReturnType<typeof setTimeout> | undefined

  constructor (
    private app: App,
    private queries: Queries,
    private recorder: Recorder,
    tuners: Tuners,
    private archive: ArchiveCopies
  ) {
    this.rules = new SeriesRules(app, queries, recorder, this)
    this.sharing = new Sharing(app, queries, recorder, tuners, this)
    this.later = new Afterwards(app, queries, recorder, archive, this)
    // What was running when the server stopped gets another go (`tick` sees to those that are over by now)
    for (const s of this.list().filter((x) => x.status === 'active')) this.save({ ...s, status: 'pending' })
    const look = () => { this.tick().catch((e) => app.log('warn', 'scheduler: ' + e)) }
    this.timer = setInterval(look, EVERY)
    this.rulesTimer = setInterval(() => { void this.rules.apply() }, HOUR)
    this.first = setTimeout(() => { look(); void this.rules.apply() }, 3000)
    this.timer.unref?.(); this.rulesTimer.unref?.(); this.first.unref?.()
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

  /**
   * May this profile hear of what is booked there? (With the channel gone nobody knows what category it was in:
   * a kids profile then sees its own.)
   */
  fits (who: Who | undefined, channelId: string, userId?: string) {
    if (!who?.kids) return true
    const ch = this.queries.channel(channelId)
    return ch ? fitFor(who, ch) : userId === who.id
  }

  /** Reminders are personal; recordings are shared by everyone. */
  forUser (who: Who): Schedule[] {
    const all = this.list()
    const book = this.sharing.booked(all)
    const theirs = all.filter((s) => s.kind === 'record' || s.userId === who.id)
    return theirs.filter((s) => this.fits(who, s.channelId, s.userId)).map((s) => {
      if (s.archive) return { ...s, percent: this.archive.percent(s.id) }
      const clash = s.kind === 'record' && s.status === 'pending' ? this.sharing.clashes(s, book, who) : []
      if (!clash.length) return s
      return { ...s, clash, catchup: this.later.inArchive(this.queries.channel(s.channelId), s.start) }
    })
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
    byTime?: boolean
  }, on = false): { on: boolean, schedule?: Schedule } {
    const past = p.stop <= Date.now()
    const id = idFor(kind, ch.id, p.start, userId)
    let existing = this.get(id)
    // (stopped a moment ago, and only looked at still: asked for again, it is to be made again)
    if (on && existing?.status === 'active' && !existing.archive && !this.isMaking(id)) {
      this.attempts.delete(id)
      existing = undefined
    }
    // (one that ends sooner, or that follows a programme, isn't what was asked for)
    if (existing && isOn(existing) && on && p.byTime) {
      throw new HttpError(409, `${existing.title} is set to ${kind} on ${ch.name} from that very minute already.`)
    }
    if (existing && isOn(existing) && on) return { on: true, schedule: existing }
    if (existing && (isOn(existing) || (past && kind === 'remind'))) {
      this.takeOff(id)
      return { on: false }
    }
    if (past && kind === 'record') return { on: true, schedule: this.later.book(id, userId, ch, p) }
    // (being recorded under the time it was booked for: the guide has moved it since)
    const made = kind === 'record' && !p.byTime ? this.making(ch, p) : undefined
    const moved = made?.scheduleId ? this.get(made.scheduleId) : undefined
    if (moved) return { on: true, schedule: moved }
    const s = this.booking(id, kind, userId, ch, p)
    this.save(s)
    // Already on: start now
    if (p.start <= Date.now() && p.stop > Date.now()) void this.tick()
    return { on: true, schedule: s }
  }

  private booking (id: string, kind: Schedule['kind'], userId: string, ch: Channel, p: {
    start: number
    stop: number
    title: string
    sub?: string
    byTime?: boolean
  }): Schedule {
    const follows = kind === 'record' && !p.byTime
    const guide = follows && ch.epgKey ? this.queries.programmes.current(ch.epgKey, p.start + MINUTE) : undefined
    const rule = follows ? this.rules.takeBack(id, p.title, [guide?.ep, guide?.sub, p.sub]) : undefined
    return {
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
      ...(p.byTime ? { byTime: true } : {}),
    }
  }

  private isMaking (id: string) {
    return this.beginning.has(id) || this.recorder.activeAll().some((r) => r.scheduleId === id)
  }

  /** The recording being made of this programme, to its end. (One of so many minutes may end before it does.) */
  private making (ch: Channel, p: { start: number, stop: number }) {
    return this.recorder.activeFor(ch.id).find((r) => r.programmeStart === p.start && r.until >= p.stop)
  }

  /**
   * Records what is on now, at once, for somebody who waits for it to begin. It is a booking like any other: it
   * goes on after a restart of the server, follows the guide, is fetched from the archive if it is lost, and is
   * made once, whoever asks for it and however often. `from`: from this moment on, not from its beginning.
   */
  async recordNow (userId: string, ch: Channel, p: Programme, from?: number): Promise<Recording & { until: number }> {
    const running = this.making(ch, p)
    if (running) return running
    const id = scheduleId(ch.id, p.start, 'record')
    const had = this.get(id)
    const s: Begun = isOn(had) && !had!.archive
      ? had!
      : { ...this.booking(id, 'record', userId, ch, { ...p, sub: p.sub ?? p.ep }), ...(from ? { from } : {}) }
    // (only the extra minutes after another programme may be in the way: those give way)
    this.sharing.makesRoom(s, ch)
    this.save({ ...s, status: 'active', error: undefined })
    let rec: Recording
    try {
      rec = await this.begin(s, ch)
    } catch (e) {
      // (it is said at once, to whoever asked; what was booked before that stays booked)
      if (!isOn(had)) this.cancel(id); else if (this.get(id)) this.save({ ...had!, status: 'pending' })
      throw e
    }
    return this.recorder.activeFor(ch.id).find((r) => r.id === rec.id) ?? { ...rec, until: p.stop }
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

  /** What is being recorded goes on for as long as the guide says its programme does now */
  private followOn (s: Schedule, now: number) {
    const ch = this.queries.channel(s.channelId)
    const rec = ch && this.recorder.activeFor(ch.id).find((r) => r.scheduleId === s.id)
    if (!ch?.epgKey || !rec) return
    const guide = this.queries.programmes.between(ch.epgKey, s.start - LOOK_WITHIN, s.start + LOOK_WITHIN)
    const title = normTitle(s.title)
    // (still where it was, though it may be over: not the next one of the same name, then)
    const there = guide.find((p) => p.start === s.start && normTitle(p.title) === title)
    const found = there ?? findAgain(s, guide, now)
    if (!found || found === 'gone' || (found.start === rec.programmeStart && found.stop === rec.programmeStop)) return
    const episode = !!s.sub && [found.ep, found.sub].some((x) => x?.toLowerCase() === s.sub!.toLowerCase())
    const over = episode ? found.start < s.stop && found.stop > s.start : mostlyTogether(s, found)
    if (!there && !over) return
    const until = Math.min(found.stop, found.start + LONGEST) + this.pads(s).after
    this.recorder.follow(rec.id, found, until)
    // (its id is the time it was booked for, and stays: the recording is known by it)
    this.save({ ...s, stop: Math.max(s.stop, found.stop) })
    if (found.stop > s.stop) this.app.log('info', `${s.title} ends later: its recording goes on with it`)
  }

  /**
   * A guide was read: what is booked goes to where its programme is now, at once, and the rules look for new showings,
   * which takes a moment in a big guide (what comes back is when they have)
   */
  guideRead (): Promise<void> {
    const now = Date.now()
    const moves: { s: Schedule, to: Schedule }[] = []
    for (const s of this.list()) {
      if (s.archive || s.byTime || (s.status !== 'active' && (s.status !== 'pending' || s.start <= now))) continue
      // One at a time: a booking that can't be read must not keep all the others where they were
      try {
        if (s.status === 'active') { this.followOn(s, now); continue }
        const key = this.queries.channel(s.channelId)?.epgKey
        if (!key) continue
        const near = this.queries.programmes.between(key, s.start - LOOK_WITHIN, s.start + LOOK_WITHIN)
        const found = findAgain(s, near, now)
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
    return this.rules.apply()
  }

  /** What a profile set up itself, or everything if it is an admin's: what became of the others is for them to see */
  clearFinished (who: Who & { role?: string }) {
    for (const s of this.forUser(who)) {
      if (s.userId && s.userId !== who.id && who.role !== 'admin') continue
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
    this.save({ ...s, status: 'active', error: undefined })
    try { await this.begin(s, ch) } catch (e) {
      const msg = (e as Error).message
      // No stream free after all: recorded from when there is one, if that is before it ends
      if ((e as { code?: string }).code === 'connection_limit' && s.stop > Date.now() + MINUTE) {
        if (this.get(s.id)) this.save({ ...s, status: 'pending', error: msg })
        return
      }
      if (!this.get(s.id)) return
      if (this.later.rescue(s, msg)) return
      this.save({ ...s, status: 'failed', error: msg })
      for (const u of this.app.auth.users()) {
        if (this.fits(u, s.channelId, s.userId)) this.app.toast(`Couldn't record ${s.title}: ${msg}`, 'error', u.id)
      }
      this.lost(s, msg)
    }
  }

  /** Those whose channel is being opened: asked for again meanwhile, they are the same recording */
  private beginning = new Map<string, Promise<Recording>>()

  /** The last go at each booking: the recording of the one before may only be looked at still (ffprobe) */
  private attempts = new Map<string, object>()

  private begin (s: Begun, ch: Channel): Promise<Recording> {
    const under = this.beginning.get(s.id)
    if (under) return under
    const made = this.startOn(s, ch).finally(() => this.beginning.delete(s.id))
    this.beginning.set(s.id, made)
    return made
  }

  private async startOn (s: Begun, ch: Channel): Promise<Recording> {
    const attempt = {}
    this.attempts.set(s.id, attempt)
    const pad = this.pads(s)
    const p = ch.epgKey && !s.byTime ? this.queries.programmes.current(ch.epgKey, s.start + 60_000) : undefined
    const rec = await this.recorder.start(ch, {
      title: s.title,
      sub: s.sub ?? p?.sub ?? p?.ep,
      desc: p?.desc,
      // (a programme the guide has end weeks from now, a wrong year or a placeholder, is recorded for a day
      // and not until the disk is full)
      until: Math.min(s.stop, s.start + LONGEST) + pad.after,
      from: s.from ?? s.start - pad.before,
      asked: s.from,
      userId: s.userId,
      scheduleId: s.id,
      ruleId: s.ruleId,
      programmeStart: s.start,
      programmeStop: s.stop,
      onDone: (made, { ok, byHand, final, deleted }) => {
        // (asked for again right after it was stopped or deleted, the booking of this name is another recording's)
        if (this.attempts.get(s.id) !== attempt) return false
        this.attempts.delete(s.id)
        const cur = this.get(s.id)
        if (!cur) return false
        if (deleted) { this.takeOff(s.id); return true }
        const why = ok ? (made.missing ? this.partOf(made) : '') : made.error ?? 'Nothing came in.'
        if (why && !byHand && !final && this.later.rescue(cur, why, ok)) return true
        this.save({ ...cur, status: ok ? 'done' : 'failed', error: made.error ?? (why || undefined) })
        if (ok && s.ruleId) this.rules.recorded(s.ruleId)
        return false
      },
    })
    const cur = this.get(s.id)
    // Taken off while it waited for the provider: nothing of it is kept, and nobody is told that it failed
    if (!cur) this.recorder.delete(rec.id)
    // …and booked again meanwhile: this is it
    else if (cur.status === 'pending') this.save({ ...cur, status: 'active', error: undefined })
    return rec
  }

  /** The extra time before and after a programme */
  pads (s: Schedule): { before: number, after: number } {
    if (s.byTime) return { before: 0, after: 0 }
    const rule = s.ruleId ? this.rules.get(s.ruleId) : undefined
    const pad = this.app.settings.recordPaddingMinutes * MINUTE
    return rule ? { before: rule.padBefore * MINUTE, after: rule.padAfter * MINUTE } : { before: pad, after: pad }
  }

  private partOf (r: Recording) {
    const missing = Math.max(1, Math.floor((r.missing ?? 0) * 1000 / MINUTE))
    return `${missing} of its ${Math.round((r.programmeStop! - r.programmeStart!) / MINUTE)} minutes ${missing === 1 ? 'is' : 'are'} missing.`
  }

  /** What was recorded of it when it was on (a restart of the server makes it more than one) */
  private made (id: string) {
    return this.recorder.list().filter((r) => r.scheduleId === id && r.status === 'done' && !r.archive)
  }

  /** A programme is over and its recording isn't running */
  private over (s: Schedule) {
    const made = this.made(s.id)
    const missing = missingFromAll(made)
    const whole = made.some((r) => !r.missing) || (made.length > 0 && !missing)
    const why = made.length ? this.partOf({ ...made[0], missing })
      : s.error ? 'Your provider had no stream free for it.' : 'The server was not running at the time.'
    if (!whole && this.later.rescue(s, why, made.length > 0)) return
    if (made.length) { this.save({ ...s, status: 'done', error: whole ? undefined : why }); return }
    this.save({ ...s, status: 'missed', error: why })
    this.lost(s, why)
  }

  /** A recording that won't be there: whoever booked it hears of it on their phone */
  lost (s: Schedule, why: string) {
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

  /** Does a recording need this source's last stream shortly? */
  recordsSoon (sourceId: string, now: number) {
    const limit = this.app.limiter.limitFor(sourceId)
    if (!limit) return false
    const booked = this.sharing.booked().get(sourceId) ?? []
    const soon = booked.filter((b) => b.start > now && b.start < now + BEFORE_RECORDING)
    return new Set(soon.map((b) => b.channelId)).size + this.app.limiter.inUse(sourceId) >= limit
  }

  async tick () {
    const now = Date.now()
    const startsAtOf = (s: Schedule) => s.start - (s.kind === 'remind' ? 30_000 : this.pads(s).before)
    const due: { id: string, start: number, again: boolean, begun: boolean }[] = []
    for (const s of this.list()) {
      if (s.status !== 'pending' || s.archive) continue
      if (s.kind === 'remind') this.remindPhone(s, now)
      if (startsAtOf(s) - (s.kind === 'record' ? ASK_BEFORE : 0) > now) continue
      due.push({
        id: s.id,
        start: s.start,
        again: s.kind === 'record' && this.later.inArchive(this.queries.channel(s.channelId), s.start),
        begun: s.kind === 'record' && this.made(s.id).length > 0,
      })
    }
    // Two at the same time and one stream: the one that had it before the server was restarted goes on, else the one
    // that can't be had from the archive afterwards goes first
    due.sort((a, b) => a.start - b.start || Number(b.begun) - Number(a.begun) || Number(a.again) - Number(b.again))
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
        if (!this.sharing.makesRoom(s, ch)) {
          this.sharing.waits(s, "Waiting for a free stream: another recording is using your provider's.")
          continue
        }
        if (!this.sharing.mayTake(s, ch, startsAt)) {
          this.sharing.waits(s, "Waiting for a free stream: someone is watching on your provider's.")
          continue
        }
      }
      if (startsAt > now || this.beginning.has(id)) continue
      await this.fire(s)
    }
    // What begins before the next look begins on time, not up to ten seconds late
    const ahead = this.list().filter((s) => s.status === 'pending' && s.kind === 'record' && !s.archive)
      .flatMap((s) => [startsAtOf(s), s.start]).filter((t) => t > now && t < now + EVERY)
    clearTimeout(this.next)
    if (ahead.length) {
      this.next = setTimeout(() => {
        this.tick().catch((e) => this.app.log('warn', 'scheduler: ' + e))
      }, Math.max(0, Math.min(...ahead) - Date.now()) + 5)
      this.next.unref?.()
    }
    this.sharing.forgetAsked()
    this.later.fetch()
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

  close () {
    this.rules.close()
    clearInterval(this.timer)
    clearInterval(this.rulesTimer)
    clearTimeout(this.first)
    clearTimeout(this.next)
  }
}

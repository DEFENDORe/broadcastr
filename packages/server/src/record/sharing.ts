// Who gets a provider's streams when there are more recordings than it allows: which bookings are in each other's
// way, another showing that isn't, and asking whoever is watching before a recording takes their stream. The sums
// are in clashes.ts; when something is due is the scheduler's business.

import type { Channel, ClashWith, Programme, RecordingCheck, Schedule } from '@broadcastr/core/types'
import { MINUTE } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import type { Tuners } from '../stream/tuners'
import { clashesWith, scheduleId, type Booking } from './clashes'
import type { Recorder } from './recorder'
import type { Scheduler, Who } from './scheduler'
import { normTitle, sameThing, type Showing } from './titles'

/** Whoever is watching has at least this long to answer, as long as the programme hasn't begun (ms) */
const TO_ANSWER = 30_000

/** A recording that is booked or being made, with its names for showing */
export type Booked = Booking & ClashWith

export class Sharing {
  constructor (
    private app: App,
    private queries: Queries,
    private recorder: Recorder,
    private tuners: Tuners,
    private scheduler: Scheduler
  ) {}

  /** Every recording that is booked or being made, by provider */
  booked (schedules = this.scheduler.list()): Map<string, Booked[]> {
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

  /** One more that is booked, in what `booked` said */
  add (book: Map<string, Booked[]>, s: Schedule) {
    const sourceId = this.queries.channel(s.channelId)?.sourceId
    if (!sourceId || s.stop < Date.now()) return
    const { id, channelId, title, channelName, start, stop } = s
    book.set(sourceId, [...book.get(sourceId) ?? [], { id, channelId, title, channelName, start, stop }])
  }

  /** `who`: whom it is for (left out: for the code) */
  clashes (want: Booking, book = this.booked(), who?: Who): ClashWith[] {
    const sourceId = this.queries.channel(want.channelId)?.sourceId
    if (!sourceId) return []
    const others = book.get(sourceId) ?? []
    return (clashesWith(want, others, this.app.limiter.limitFor(sourceId)) as Booked[])
      .map(({ id, channelId, title, channelName, start, stop }) => ({
        // (only a booked one is saved from the archive by itself)
        id,
        title: this.scheduler.fits(who, channelId) ? title : 'Another recording',
        channelName: this.scheduler.fits(who, channelId) ? channelName : 'another channel',
        start,
        stop,
        catchup: id.startsWith('record:') && this.scheduler.later.inArchive(this.queries.channel(channelId), start),
      }))
  }

  /**
   * Another showing of the same thing that clashes with nothing: on the same channel if there is one (`here`:
   * only there). `rows`: what the guide has under that title (SeriesRules.showings), which is looked for in a thread
   * of its own.
   */
  otherShowing (
    ch: Channel, p: Showing, rows: Programme[], book: Map<string, Booked[]>, here = false
  ): RecordingCheck['later'] {
    const guide = ch.epgKey ? this.queries.programmes.current(ch.epgKey, p.start + MINUTE) : undefined
    const want = guide && normTitle(guide.title) === normTitle(p.title) ? guide : p
    const soon = Date.now() + 2 * MINUTE
    const free = this.scheduler.rules.among({ title: p.title, newOnly: false }, rows, 300)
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
  async check (ch: Channel, p: Showing, now = false, who?: Who): Promise<RecordingCheck> {
    const book = this.booked()
    const clashes = this.clashes(
      { id: scheduleId(ch.id, p.start, 'record'), channelId: ch.id, start: p.start, stop: p.stop },
      book,
      who
    )
    const later = clashes.length
      ? this.otherShowing(ch, p, await this.scheduler.rules.showings(p.title), book) : undefined
    const watched = now && this.app.settings.recordingsPreempt ? this.tuners.inTheWay(ch) : undefined
    const name = watched?.channelId && !this.scheduler.fits(who, watched.channelId) ? 'another channel' : watched?.title
    return {
      limit: this.app.limiter.limitFor(ch.sourceId),
      clashes,
      catchup: this.scheduler.later.inArchive(ch, p.start),
      later,
      stops: name,
    }
  }

  /**
   * Whether the other recordings leave a stream for this one. Only the extra minutes after a programme
   * left on one of them? It ends now, for this one to begin. (The extra minutes before are simply
   * waited out. Without this, two programmes in a row on different channels clashed on an account
   * with one stream, and the second was lost altogether.)
   */
  makesRoom (s: Schedule, ch: Channel): boolean {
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

  /** Nobody need be asked about those that are no longer to come */
  forgetAsked () {
    for (const id of this.asked.keys()) if (this.scheduler.get(id)?.status !== 'pending') this.asked.delete(id)
  }

  /**
   * A recording is about to need the stream somebody is watching: they are asked first. Returns
   * whether it may go ahead now.
   */
  mayTake (s: Schedule, ch: Channel, startsAt: number): boolean {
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
      const named = this.scheduler.fits(this.app.auth.user(u), s.channelId, s.userId)
      this.app.events.send(
        {
          type: 'takeover',
          scheduleId: s.id,
          title: named ? s.title : 'A recording',
          channelName: named ? s.channelName : 'another channel',
          start: s.start,
          at,
          goesAhead: recordingsPreempt,
          catchup: this.scheduler.later.inArchive(ch, s.start),
          watching,
        },
        u
      )
    }
    return recordingsPreempt && (now >= s.start || now - ask.at >= TO_ANSWER)
  }

  /** Somebody watching answered: the recording may have the stream, or they would rather keep watching */
  async answer (id: string, record: boolean, by: {
    id: string
    name: string
  }): Promise<{ later?: RecordingCheck['later'], catchup?: boolean }> {
    const s = this.scheduler.get(id)
    const ask = this.asked.get(id)
    // Only whoever was asked has a say. (Anybody could have somebody else's recording missed here, or let it take
    // the stream of a person who was never asked.)
    if (!s || s.kind !== 'record' || s.status !== 'pending' || !ask?.users.has(by.id)) return {}
    if (record) {
      ask.agreed = true
      void this.scheduler.tick()
      return {}
    }
    const why = `${by.name} chose to keep watching something else.`
    if (this.scheduler.later.rescue(s, why, false, by.id)) return { catchup: true }
    this.scheduler.save({ ...s, status: 'missed', error: why })
    if (by.id !== s.userId) this.scheduler.lost(s, why)
    const ch = this.queries.channel(s.channelId)
    const named = this.scheduler.fits(this.app.auth.user(by.id), s.channelId, s.userId)
    if (!ch || !named) return {}
    const rows = await this.scheduler.rules.showings(s.title)
    return { later: this.otherShowing(ch, s, rows, this.booked()) }
  }

  /** It has to wait: says so on the list of what's coming up */
  waits (s: Schedule, why: string) {
    if (Date.now() >= s.start && s.error !== why) this.scheduler.save({ ...s, error: why })
  }
}

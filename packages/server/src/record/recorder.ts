// Recordings are written by the server from the channel's tuner, so they keep going with every
// client closed, and a channel someone is watching is recorded over the same provider connection.

import { createWriteStream, mkdirSync, rmSync, statSync, existsSync, type WriteStream } from 'node:fs'
import { join, dirname, isAbsolute } from 'node:path'
import type { Channel, Recording } from '@broadcastr/core/types'
import { uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Tuners } from '../stream/tuners'
import { BehindError, type Tuner } from '../stream/tuner'
import { probe } from '../stream/probe'
import { HttpError } from '../http/router'

/**
 * Hears how a recording went. Returns true if it is had some other way after all, and says so itself. `deleted`:
 * somebody deleted it while it ran.
 */
type OnDone = (rec: Recording, o: { ok: boolean, byHand: boolean, final: boolean, deleted?: boolean }) => boolean

interface Active {
  rec: Recording
  channel: Channel
  until: number
  ctrl: AbortController
  out: WriteStream
  timer: ReturnType<typeof setTimeout>
  tuner: Tuner | null
  onDone?: OnDone
  /** Somebody ended it: that it isn't all there is what they wanted */
  byHand?: boolean
  /** Someone chose this end: it isn't cut short for the recording after it */
  firm?: boolean
  /** Set when the file could not be written (disk full, drive gone) */
  writeError?: string
  /** How much there was when last looked, and since when it has been the same; `told`: somebody knows */
  seen: { bytes: number, since: number, told?: boolean }
}

/**
 * As long as a name gets, in bytes. A file's name may have 255 of them on Linux, the date and `.ts` come after it,
 * and a letter is two of them in Cyrillic, Greek, Arabic or Hebrew, three in Chinese, Japanese or Thai: cut at
 * 120 letters, a long title in those could not be written, and its recording failed before it began.
 */
const NAME_BYTES = 200

/** The beginning of a name: 120 letters at most, as many as fit in `NAME_BYTES`, and never half a letter */
function cut (s: string) {
  let out = ''
  let bytes = 0
  for (const letter of s) {
    bytes += Buffer.byteLength(letter)
    if (bytes > NAME_BYTES || out.length + letter.length > 120) break
    out += letter
  }
  return out
}

/** A name that is safe as one folder or file name (never "..", never a path) */
const safeName = (s: string) =>
  cut(s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim())
    || 'Recording'
const stamp = (t: number) => {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`
}

/**
 * A recording's place in the recordings folder (`dir`): a name nothing there has yet. The same programme begun twice
 * in a minute would otherwise be written over the first, and deleting one would delete both.
 */
export function freeName (dir: string, channel: string, title: string, started: number) {
  const base = join(safeName(channel), `${safeName(title)} ${stamp(started)}`)
  for (let n = 1; ; n++) {
    const file = `${base}${n > 1 ? ` (${n})` : ''}.ts`
    if (!existsSync(join(dir, file))) return file
  }
}

/** Waits until a file stream can take more (or has failed or closed: there is nothing to wait for then) */
export function writable (out: WriteStream): Promise<void> {
  if (out.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      out.off('drain', done)
      out.off('close', done)
      resolve()
    }
    out.on('drain', done)
    out.on('close', done)
  })
}

/** Smaller than this is no video */
export const NOTHING = 188 * 100
/** The longest a timer can wait (24.8 days): told to wait longer, it goes off the next moment */
const LONGEST_TIMER = 2 ** 31 - 1
/** The longest a recording may be asked to be or to go on for, in minutes */
const MOST_MINUTES = 24 * 60
/** …which no recording goes past by itself (ms), whatever a guide says of when its programme ends */
export const LONGEST = MOST_MINUTES * 60_000

/**
 * The minutes somebody asked a recording to be, or to go on for. Undefined: none were given. Anything but a
 * sensible number is refused: an end that is no time at all, or too far off for a timer, ended it as it began.
 */
export function minutesAsked (n: unknown): number | undefined {
  if (!n) return undefined
  const minutes = Number(n)
  if (!(minutes >= 1 && minutes <= MOST_MINUTES)) {
    throw new HttpError(400, 'A recording can be between 1 minute and 24 hours long.')
  }
  return minutes
}
/** Less than this missing from a programme isn't worth a word (guides aren't that exact) */
const MISSED = 60

/** Seconds of the booked programme that aren't in its recording: it began late, broke off, or had gaps */
function missingFrom (r: Recording): number | undefined {
  const { programmeStart, programmeStop, started, ended, duration } = r
  if (!r.scheduleId || !programmeStart || !programmeStop || !ended) return undefined
  const late = Math.max(0, started - programmeStart)
  const early = Math.max(0, programmeStop - ended)
  const gaps = duration === undefined ? 0 : Math.max(0, ended - started - duration * 1000)
  const missing = Math.round(Math.min(programmeStop - programmeStart, late + early + gaps) / 1000)
  return missing > MISSED ? missing : undefined
}

/**
 * Nothing coming in for this long is worth telling someone, while there may still be something to do about it
 * (overridable for tests)
 */
const QUIET = Number(process.env.BROADCASTR_QUIET_SECONDS || 120) * 1000

export class Recorder {
  private active = new Map<string, Active>()
  private watch: ReturnType<typeof setInterval>
  private closing = false

  constructor (private app: App, private tuners: Tuners) {
    // Recordings that were running when the server stopped are finished (what was written is kept)
    for (const r of this.list().filter((x) => x.status === 'recording')) this.brokenOff(r)
    this.watch = setInterval(() => this.lookForQuiet(), QUIET / 4)
    this.watch.unref?.()
  }

  private brokenOff (r: Recording) {
    const file = this.path(r)
    const { size, mtimeMs } = existsSync(file) ? statSync(file) : { size: 0, mtimeMs: Date.now() }
    const rec: Recording = {
      ...r,
      status: size > NOTHING ? 'done' : 'failed',
      ended: Math.round(mtimeMs),
      bytes: size,
      error: 'The server stopped during this recording.',
    }
    this.save({ ...rec, missing: missingFrom(rec) })
  }

  /** Recordings that are running but getting nothing: the channel is down, or the provider refuses it */
  private lookForQuiet () {
    const now = Date.now()
    for (const a of this.active.values()) {
      const { seen, rec } = a
      if (rec.bytes !== seen.bytes) { a.seen = { bytes: rec.bytes, since: now }; continue }
      if (seen.told || now - seen.since < QUIET) continue
      seen.told = true
      this.app.log(
        'warn',
        `recording ${rec.title}: nothing has come in for ${Math.round((now - seen.since) / 1000)} seconds`
      )
      this.app.phone?.tell(
        {
          kind: 'failed',
          title: `Trouble recording ${rec.title}`,
          text: `Nothing is coming in from ${rec.channelName}. It keeps trying.`,
        },
        rec.userId
      )
    }
  }

  get dir () { return this.app.settings.recordingsDir || this.app.paths.recordings }

  list (): Recording[] { return this.app.db.docs<Recording>('recordings').all('ORDER BY started DESC') }
  get (id: string) { return this.app.db.docs<Recording>('recordings').get(id) }
  isActive (id: string) { return this.active.has(id) }
  activeFor (channelId: string) {
    return [...this.active.values()].filter((a) => a.channel.id === channelId).map((a) => ({
      ...a.rec,
      until: a.until,
    }))
  }
  activeAll () { return [...this.active.values()].map((a) => ({ ...a.rec, until: a.until })) }
  /** What is being recorded, and until when its channel is really needed: the extra minutes after a programme can go */
  bookings () {
    return [...this.active.values()].map((a) => {
      const { id, scheduleId, title, channelName, programmeStart, programmeStop, started } = a.rec
      const stop = a.firm || !programmeStop ? a.until : Math.min(a.until, programmeStop)
      return {
        id: scheduleId ?? id,
        recording: id,
        channelId: a.channel.id,
        sourceId: a.channel.sourceId,
        title,
        channelName,
        start: programmeStart ?? started,
        stop,
      }
    })
  }

  private save (r: Recording) {
    this.app.db.run(
      'INSERT OR REPLACE INTO recordings (id, data, started, status) VALUES (?, ?, ?, ?)',
      r.id, JSON.stringify(r), r.started, r.status
    )
    this.app.changed(['recordings'])
  }

  /** One that is finished already (saved from the provider's archive) */
  add (r: Recording) {
    this.save(r)
    this.app.events.send({ type: 'recording', id: r.id, status: r.status, title: r.title })
    this.app.log('info', `saved from catch-up: ${r.title} (${Math.round(r.bytes / 1e6)} MB)`)
    this.app.phone?.tell(
      { kind: 'recorded', title: r.title, text: `Saved from catch-up on ${r.channelName}. Ready to watch.` },
      r.userId
    )
  }

  path (r: Recording) { return isAbsolute(r.file) ? r.file : join(this.dir, r.file) }

  /**
   * Starts recording `channel` until `until`. `from` (wall clock) starts earlier when the tuner's
   * buffer reaches back that far ("record from the start of the programme").
   */
  async start (channel: Channel, o: {
    title: string
    sub?: string
    desc?: string
    until: number
    from?: number
    userId?: string
    scheduleId?: string
    ruleId?: string
    programmeStart?: number
    programmeStop?: number
    firm?: boolean
    onDone?: OnDone
  }): Promise<Recording> {
    const id = uid()
    const tuner = await this.tuners.open(channel, 'original', { recording: true, label: `recording ${o.title}` })
    tuner.recordings.add(id)
    const started = o.from && o.from > tuner.startTime ? o.from : Date.now()
    const rel = freeName(this.dir, channel.name, o.title, started)
    const file = join(this.dir, rel)
    try {
      mkdirSync(dirname(file), { recursive: true })
    } catch (e) {
      // Let go of the channel again: nothing is recording it (the tuner closes itself when unused)
      tuner.recordings.delete(id)
      throw new HttpError(500, `Can't write to the recordings folder (${this.dir}): ${(e as Error).message}`)
    }
    const rec: Recording = {
      id,
      title: o.title,
      sub: o.sub,
      desc: o.desc,
      channelName: channel.name,
      channelId: channel.id,
      sourceId: channel.sourceId,
      group: channel.group,
      ...(channel.given ? { given: channel.given } : {}),
      started,
      bytes: 0,
      file: rel,
      status: 'recording',
      userId: o.userId,
      scheduleId: o.scheduleId,
      ruleId: o.ruleId,
      programmeStart: o.programmeStart,
      programmeStop: o.programmeStop,
    }
    const out = createWriteStream(file)
    const ctrl = new AbortController()
    const a: Active = {
      rec,
      channel,
      until: o.until,
      ctrl,
      out,
      tuner,
      seen: { bytes: 0, since: Date.now() },
      onDone: o.onDone,
      firm: o.firm,
      timer: this.endAt(id, o.until),
    }
    this.active.set(id, a)
    // Disk full, drive unplugged: stop now and say why, rather than "recording" an empty file to the end
    out.on('error', (e) => { a.writeError = `Couldn't write the recording: ${e.message}`; this.stop(id) })
    this.save(rec)
    this.app.events.send({ type: 'recording', id, status: 'recording', title: o.title })
    void this.pump(a, tuner.keyframeBefore(tuner.offsetAt(started)))
    this.app.log(
      'info',
      `recording started: ${o.title} on ${channel.name} until ${new Date(o.until).toLocaleTimeString()}`
    )
    return rec
  }

  /** Copies from the tuner to the file; reopens the tuner if it drops before the end time. */
  private async pump (a: Active, offset: number) {
    let tuner = a.tuner
    let pos = offset
    let failures = 0
    while (!a.ctrl.signal.aborted && Date.now() < a.until) {
      try {
        if (!tuner || tuner.closed) {
          tuner = await this.tuners.open(a.channel, 'original', { recording: true, label: `recording ${a.rec.title}` })
          // (over while this waited for a stream: counted as recording, the channel would never be let go of)
          if (a.ctrl.signal.aborted) break
          tuner.recordings.add(a.rec.id)
          a.tuner = tuner
          pos = tuner.liveOffset(0)
        }
        for await (const chunk of tuner.readFrom(pos, a.ctrl.signal)) {
          pos += chunk.length
          a.rec.bytes += chunk.length
          if (!a.out.write(chunk)) await writable(a.out)
          if (a.writeError) break
          if (Date.now() >= a.until) break
        }
        failures = 0
        if (tuner.closed && Date.now() < a.until) {
          a.rec.error = tuner.error
          await new Promise((r) => setTimeout(r, 2000))
        }
      } catch (e) {
        if (e instanceof BehindError) { pos = e.behind; continue }
        if ((e as Error).name === 'AbortError') break
        failures++
        a.rec.error = (e as Error).message
        if (failures > 20) break
        await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * failures)))
      }
    }
    if (this.active.has(a.rec.id)) await this.finish(a.rec.id)
  }

  extend (id: string, minutes: number) {
    const a = this.active.get(id)
    if (!a) throw new HttpError(404, 'That recording is not running.')
    a.until += minutes * 60_000
    a.firm = true
    clearTimeout(a.timer)
    a.timer = this.endAt(id, a.until)
    return a.until
  }

  /**
   * The timer that ends a recording at its time. An end further off than a timer can wait (a guide may say
   * anything) is waited for in parts: set as it is, the recording ended the moment it began, with nothing in it.
   */
  private endAt (id: string, until: number): ReturnType<typeof setTimeout> {
    const wait = Math.max(1000, until - Date.now())
    if (wait <= LONGEST_TIMER) return setTimeout(() => this.stop(id), wait)
    return setTimeout(() => {
      const a = this.active.get(id)
      if (a) a.timer = this.endAt(id, a.until)
    }, LONGEST_TIMER)
  }

  stop (id: string, byHand = false) {
    const a = this.active.get(id)
    if (!a) return
    a.byHand = byHand
    a.until = Math.min(a.until, Date.now())
    a.ctrl.abort()
    void this.finish(id)
  }

  private async finish (id: string) {
    const a = this.active.get(id)
    if (!a) return
    this.active.delete(id)
    clearTimeout(a.timer)
    a.ctrl.abort()
    a.tuner?.recordings.delete(id)
    await new Promise<void>((r) => { if (a.out.destroyed) r(); else { a.out.once('close', () => r()); a.out.end() } })
    // (the server is stopping: it is seen to when it starts again, which may be before the programme ends)
    if (this.closing) return
    const file = this.path(a.rec)
    const bytes = existsSync(file) ? statSync(file).size : 0
    let duration: number | undefined
    try { duration = (await probe(file, { timeout: 30_000 })).duration } catch { duration = undefined }
    const ok = bytes > NOTHING
    a.tuner?.removeViewer('rec:' + id)
    // Deleted while it ran
    if (!this.get(id)) { a.onDone?.(a.rec, { ok, byHand: true, final: true, deleted: true }); return }
    const rec: Recording = {
      ...a.rec,
      status: ok ? 'done' : 'failed',
      ended: Date.now(),
      bytes,
      duration,
      error: a.writeError
        ?? (ok
          ? (a.rec.error && bytes ? undefined : a.rec.error)
          : (a.rec.error || 'Nothing was recorded (the channel sent no video).')),
    }
    if (ok && !a.byHand) rec.missing = missingFrom(rec)
    this.save(rec)
    this.app.events.send({ type: 'recording', id, status: rec.status, title: rec.title })
    this.app.log('info', `recording ${rec.status}: ${rec.title} (${Math.round(bytes / 1e6)} MB)`)
    if (a.onDone?.(rec, { ok, byHand: !!a.byHand, final: !!a.writeError })) return
    if (ok && !a.writeError) {
      this.app.phone?.tell(
        {
          kind: 'recorded',
          title: rec.title,
          text: `Recorded from ${rec.channelName}. ${rec.missing ? `${Math.round(rec.missing / 60)} minutes of it are missing.` : 'Ready to watch.'}`,
        },
        rec.userId
      )
    } else {
      this.app.phone?.tell(
        {
          kind: 'failed',
          title: `${ok ? 'Only part was recorded' : 'Not recorded'}: ${rec.title}`,
          text: rec.error ?? '',
        },
        rec.userId
      )
    }
  }

  delete (id: string) {
    this.stop(id, true)
    const r = this.get(id)
    if (!r) return
    this.app.db.run('DELETE FROM recordings WHERE id = ?', id)
    // (two recordings could share a file once: it goes with the last of them)
    const shared = this.list().some((x) => x.file === r.file)
    if (!shared) try { rmSync(this.path(r), { force: true }) } catch { /* ignore */ }
    this.app.changed(['recordings'])
  }

  rename (id: string, title: string) {
    const r = this.get(id)
    if (r) this.save({ ...r, title })
  }

  /** Size so far (in-progress recordings grow) */
  size (r: Recording) { try { return statSync(this.path(r)).size } catch { return 0 } }

  stopAll () {
    this.closing = true
    clearInterval(this.watch)
    for (const id of [...this.active.keys()]) this.stop(id)
  }
}

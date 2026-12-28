// Recordings are written by the server from the channel's tuner, so they keep going with every
// client closed, and a channel someone is watching is recorded over the same provider connection.

import { createWriteStream, mkdirSync, rmSync, statSync, existsSync, type WriteStream } from 'node:fs'
import { basename, join, dirname, isAbsolute } from 'node:path'
import type { Channel, Recording } from '@broadcastr/core/types'
import { uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { fitFor } from '../data/parental'
import type { Tuners } from '../stream/tuners'
import { BehindError, type Tuner } from '../stream/tuner'
import { Stitcher } from '../stream/stitch'
import { probe } from '../stream/probe'
import { giveRoom } from '../stream/filmKept'
import { diskSays, freeOn, sameDisk } from '../disk'
import { HttpError } from '../http/router'

/**
 * Hears how a recording went. Returns true if it is had some other way after all, and says so itself. `deleted`:
 * somebody deleted it while it ran.
 */
type OnDone = (rec: Recording, o: { ok: boolean, byHand: boolean, final: boolean, deleted?: boolean }) => boolean

/** `from`: somebody wanted it from this moment on, not from its programme's beginning. (Stored, for a restart.) */
type Kept = Recording & { from?: number }

interface Active {
  rec: Kept
  channel: Channel
  until: number
  ctrl: AbortController
  out: WriteStream
  timer: ReturnType<typeof setTimeout>
  tuner: Tuner | null
  /** How far into the channel it has copied (bytes) */
  at?: number
  onDone?: OnDone
  /** Somebody ended it: that it isn't all there is what they wanted */
  byHand?: boolean
  /** Someone chose this end: it isn't cut short for the recording after it */
  firm?: boolean
  /** Set when the file could not be written (disk full, drive gone), with the end it should have had */
  writeError?: string
  meant?: number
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

/** What a recording's file is called, without any folder: also what a download of it is called */
export const fileName = (title: string, started: number) => `${safeName(title)} ${stamp(started)}.ts`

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
function missingFrom (r: Kept): number | undefined {
  const { programmeStart, programmeStop, started, ended, duration } = r
  if (!r.scheduleId || !programmeStart || !programmeStop || !ended) return undefined
  const late = Math.max(0, started - Math.max(programmeStart, r.from ?? 0))
  const early = Math.max(0, programmeStop - ended)
  const gaps = duration === undefined ? 0 : Math.max(0, ended - started - duration * 1000)
  const missing = Math.round(Math.min(programmeStop - programmeStart, late + early + gaps) / 1000)
  return missing > MISSED ? missing : undefined
}

/**
 * The same for a programme that was recorded in parts, as the server was restarted meanwhile: what none of them has.
 * Each by itself lacks what the others have.
 */
export function missingFromAll (parts: Recording[]): number | undefined {
  const [first] = parts
  if (!first?.programmeStart || !first.programmeStop) return undefined
  const { programmeStop } = first
  const from = Math.max(first.programmeStart, Math.min(...parts.map((r) => (r as Kept).from ?? 0)))
  let there = 0
  for (const { started, ended, duration } of parts) {
    if (!ended) continue
    const gaps = duration === undefined ? 0 : Math.max(0, ended - started - duration * 1000)
    there += Math.max(0, Math.min(ended, programmeStop) - Math.max(started, from) - gaps)
  }
  const missing = Math.round((programmeStop - from - there) / 1000)
  return missing > MISSED ? missing : undefined
}

/**
 * With less than this free (bytes) on the disk that is recorded to, what is only kept for comfort goes: what was read
 * of films, and all but the last seconds of the channels that are open. It is looked at every so often (ms).
 */
const TIGHT = 400e6
const LOOK_AT_DISK = 2000
/** Further behind its channel than this (bytes), a recording is still copying what was before it began */
const CATCHING_UP = 4e6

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
    let was = this.dir
    app.onSettings(() => {
      const old = was
      was = this.dir
      if (old !== was) this.folderChanged(old)
    })
  }

  /**
   * Recordings go to another folder from now on. Those there are stay where they are, so each is told its whole
   * path: a name in the new folder is nothing there, and deleting it left the file behind. (Moved over by hand
   * before the setting was changed, they are found where they are now.)
   */
  private folderChanged (old: string) {
    const stays = (r: Recording) =>
      isAbsolute(r.file) || existsSync(join(this.dir, r.file)) ? undefined : join(old, r.file)
    this.app.db.tx(() => {
      for (const r of this.list()) {
        const file = stays(r)
        if (file) this.write({ ...r, file })
      }
    })
    // (what is being written goes on in the old folder until it ends)
    for (const { rec } of this.active.values()) rec.file = isAbsolute(rec.file) ? rec.file : join(old, rec.file)
    this.app.changed(['recordings'])
  }

  private looked = 0
  /** A recording goes before everything that is only kept for comfort: makes room for it while there is some */
  private makeRoom () {
    const now = performance.now()
    if (now - this.looked < LOOK_AT_DISK) return
    this.looked = now
    const { tmp, buffers } = this.app.paths
    if (freeOn(this.dir) >= TIGHT) return
    if (sameDisk(this.dir, tmp)) giveRoom()
    if (!sameDisk(this.dir, buffers)) return
    let freed = 0
    // (one that began further back still has to copy from its channel's buffer: that is left until it has)
    const needed = [...this.active.values()].map((a) => a.tuner && a.tuner.total - (a.at ?? 0) > CATCHING_UP && a.tuner)
    for (const t of this.tuners.all()) {
      if (!needed.includes(t)) try { freed += t.buffer.shrink() } catch { /* the channel says so itself */ }
    }
    if (freed > 10e6) {
      this.app.log('warn', `the disk is nearly full: rewinding is down to seconds, as a recording needs the room (${
        Math.round(freed / 1e6)} MB)`)
    }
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

  private write (r: Recording) {
    this.app.db.run(
      'INSERT OR REPLACE INTO recordings (id, data, started, status) VALUES (?, ?, ?, ?)',
      r.id, JSON.stringify(r), r.started, r.status
    )
  }
  private save (r: Recording) {
    this.write(r)
    this.app.changed(['recordings'])
  }

  /** Tells every page how a recording is doing, but a kids profile nothing of one from a category for adults */
  private announce (r: Recording) {
    const event = { type: 'recording', id: r.id, status: r.status, title: r.title } as const
    if (fitFor({ kids: true }, r)) { this.app.events.send(event); return }
    for (const u of this.app.auth.users()) if (fitFor(u, r)) this.app.events.send(event, u.id)
  }

  /** One that is finished already (saved from the provider's archive) */
  add (r: Recording) {
    this.save(r)
    this.announce(r)
    this.app.log('info', `saved from catch-up: ${r.title} (${Math.round(r.bytes / 1e6)} MB)`)
    this.app.phone?.tell(
      {
        kind: 'recorded',
        title: r.title,
        text: `Saved from catch-up on ${r.channelName}. ${r.error ?? 'Ready to watch.'}`,
      },
      r.userId
    )
  }

  path (r: Recording) {
    if (!isAbsolute(r.file)) return join(this.dir, r.file)
    // (from a folder that was used before, and carried over to the one that is used now)
    const here = join(this.dir, basename(dirname(r.file)), basename(r.file))
    return !existsSync(r.file) && existsSync(here) ? here : r.file
  }

  /**
   * Starts recording `channel` until `until`. `from` (wall clock) starts earlier when the tuner's
   * buffer reaches back that far ("record from the start of the programme"). `asked`: from this moment on is
   * what somebody wanted, so what of the programme was before it isn't missing.
   */
  async start (channel: Channel, o: {
    title: string
    sub?: string
    desc?: string
    until: number
    from?: number
    asked?: number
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
      this.app.log('error', `can't write to the recordings folder ${this.dir}: ${(e as Error).message}`)
      throw new HttpError(507, `${diskSays(e) ?? "The recordings folder can't be used."} Nothing can be recorded now.`)
    }
    const rec: Kept = {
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
      ...(o.asked ? { from: o.asked } : {}),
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
    out.on('error', (e) => {
      a.writeError = `${diskSays(e) ?? "The recording's file couldn't be written."} It was recorded up to there.`
      a.meant = a.until
      this.app.log('warn', `recording ${rec.title}: ${e.message}`)
      this.stop(id)
    })
    this.save(rec)
    this.announce(rec)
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
    // A channel that is opened anew has a clock of its own. It is carried on here, or the time it was away is a hole in
    // the file that counts as recorded: nobody was told, and the archive wasn't asked for the whole of it.
    const joint = new Stitcher(Date.now, true)
    let anew = false
    a.at = pos
    while (!a.ctrl.signal.aborted && Date.now() < a.until) {
      try {
        if (!tuner || tuner.closed) {
          tuner = await this.tuners.open(a.channel, 'original', {
            recording: true,
            label: `recording ${a.rec.title}`,
            signal: a.ctrl.signal,
          })
          // (over while this waited for a stream: counted as recording, the channel would never be let go of)
          if (a.ctrl.signal.aborted) break
          tuner.recordings.add(a.rec.id)
          a.tuner = tuner
          pos = tuner.liveOffset(0)
          joint.reconnected(true)
          anew = true
        }
        for await (const chunk of tuner.readFrom(pos, a.ctrl.signal)) {
          pos += chunk.length
          a.at = pos
          a.rec.bytes += chunk.length
          this.makeRoom()
          // (it has to have seen what came before, too, and changes what it is given in place)
          const joined = joint.push(Buffer.from(chunk))
          if (!a.out.write(anew ? joined : chunk)) await writable(a.out)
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
        a.rec.error = (e as Error).message
        // No stream free at the moment: there may be one until the programme ends, so that is no failure
        if ((e as { code?: string }).code === 'connection_limit') {
          await new Promise((r) => setTimeout(r, 5000))
          continue
        }
        failures++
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
   * The guide has its programme at other times now: it goes on until `until`, or for as long as it would have.
   * (Never shorter: guides are not that exact, and a recording that is too long loses nothing.)
   */
  follow (id: string, p: { start: number, stop: number }, until: number) {
    const a = this.active.get(id)
    if (!a) return
    if (until > a.until) {
      a.until = until
      clearTimeout(a.timer)
      a.timer = this.endAt(id, until)
    }
    a.rec.programmeStart = p.start
    a.rec.programmeStop = p.stop
    this.save(a.rec)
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
      // (a computer that slept past the end wakes hours later: that isn't when it ended)
      ended: Math.min(Date.now(), a.until),
      bytes,
      duration,
      error: a.writeError
        ?? (ok
          ? (a.rec.error && bytes ? undefined : a.rec.error)
          : (a.rec.error || 'Nothing was recorded (the channel sent no video).')),
    }
    if (ok && !a.byHand) rec.missing = missingFrom(rec)
    // (whatever was recorded until the disk was full is only a part of it, booked or not)
    if (ok && a.meant) {
      const missing = Math.round((a.meant - rec.ended!) / 1000)
      if (missing > MISSED) rec.missing = Math.max(missing, rec.missing ?? 0)
    }
    this.save(rec)
    this.announce(rec)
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
    // (and how far anybody had got with it)
    this.app.db.run('DELETE FROM progress WHERE item_id = ?', id)
    // (two recordings could share a file once: it goes with the last of them)
    const shared = this.list().some((x) => x.file === r.file)
    if (!shared) try { rmSync(this.path(r), { force: true }) } catch { /* ignore */ }
    this.app.changed(['recordings', 'progress'])
  }

  rename (id: string, title: string) {
    const r = this.get(id)
    if (r) this.save({ ...r, title })
    // (one that is still being made is written down again when it ends)
    const a = this.active.get(id)
    if (a) a.rec.title = title
  }

  /** Size so far (in-progress recordings grow) */
  size (r: Recording) { try { return statSync(this.path(r)).size } catch { return 0 } }

  stopAll () {
    this.closing = true
    clearInterval(this.watch)
    for (const id of [...this.active.keys()]) this.stop(id)
  }
}

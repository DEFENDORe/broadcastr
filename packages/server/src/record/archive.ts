// Programmes that have already been shown, saved from the provider's catch-up archive. Unlike a live
// recording this is in no hurry, and nobody should notice it: it waits until the provider has a
// stream to spare and has been left alone for a while, and gives that stream back the moment anybody
// else needs it. What had arrived by then is kept, and the rest is asked for later (a provider that
// can't hand over the rest starts from the beginning). When to begin, and what to do after a failure,
// is the scheduler's business.

import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Channel, MediaProbe, Recording, Schedule } from '@broadcastr/core/types'
import { hash, MINUTE, uid } from '@broadcastr/core/lib/util'
import { canCatchup, laterStart } from '@broadcastr/core/lib/catchup'
import type { App } from '../app'
import { isLimitStatus, type Slot } from '../net/limiter'
import { PROVIDER, upstream } from '../net/fetch'
import { archiveUrl, kindOf } from '../stream/urls'
import { diskSays } from '../disk'
import { ff, kill, lastError, spawnFfmpeg, type FfProc } from '../stream/ffmpeg'
import { probe } from '../stream/probe'
import { audioAacArgs } from '../stream/encode'
import { needsAudioFix } from '../stream/ts'
import { NOTHING, freeName, writable, type Recorder } from './recorder'

/** The provider is left alone this long before its stream is used (overridable for tests) */
export const ARCHIVE_QUIET = Number(process.env.BROADCASTR_ARCHIVE_QUIET_SECONDS || 60) * 1000
/** Nothing for this long: the connection is as good as gone */
const STALLED = 60_000
/** Why a copy can't be written down (Node's own words have the path in them) */
const cantWrite = (e: unknown) => diskSays(e) ?? "The recording's file couldn't be written."
/** A server that never ends the programme is cut off this long after it should have */
const OVERTIME = 30 * MINUTE
/** An Xtream archive address says how many minutes it wants, so what comes ends by itself */
const ENDS_BY_ITSELF = /\/timeshift\/[^/]+\/[^/]+\/\d+\//

export type Outcome =
  /** `whole`: the programme is all there */
  | { end: 'done', error?: string, whole?: boolean }
  /** Somebody else needed the stream, or the provider has none to spare */
  | { end: 'waits' }
  /** `final`: trying again won't help */
  | { end: 'failed', error: string, final?: boolean }

interface Copy {
  schedule: Schedule
  channel: Channel
  from: number
  to: number
  ctrl: AbortController
  /** The file it is put in until it is all there */
  part: string
  slot: Slot | null
  proc: FfProc | null
  bytes: number
  total?: number
  /** It was taken off the list: nothing of it is kept */
  dropped?: boolean
}

export class ArchiveCopies {
  private running = new Map<string, Copy>()
  private closed = false
  private dir: string

  constructor (private app: App, private recorder: Recorder) {
    this.dir = recorder.dir
    app.onSettings(() => { if (recorder.dir !== this.dir) this.folderChanged() })
  }

  private part (id: string) { return join(this.dir, `.saving-${hash(id)}.part`) }

  /** Recordings go to another folder: what had begun to arrive in the old one goes, and is asked for again */
  private folderChanged () {
    const old = this.dir
    this.dir = this.recorder.dir
    for (const c of this.running.values()) this.halt(c)
    const here = new Set([...this.running.values()].map((c) => c.part))
    try {
      for (const name of readdirSync(old)) {
        // (those still being written go once they are closed: see `start`)
        const file = join(old, name)
        if (/^\.saving-\w+\.part$/.test(name) && !here.has(file)) rmSync(file, { force: true })
      }
    } catch { /* the old folder can't be reached: nothing to tidy up there */ }
  }

  /** Is this source's stream being used for this now? */
  using (sourceId: string) { return [...this.running.values()].some((c) => c.channel.sourceId === sourceId) }

  /** May one begin on this source? Only with a stream to spare, on a provider nobody has just been using. */
  free (sourceId: string) {
    const { limiter } = this.app
    const limit = limiter.limitFor(sourceId)
    if (this.closed || this.using(sourceId) || (limit && limiter.inUse(sourceId) >= limit)) return false
    return limiter.quietFor(sourceId) >= ARCHIVE_QUIET
  }

  /** How far one is, in percent (undefined: not running, or the provider didn't say how much there is) */
  percent (id: string): number | undefined {
    const c = this.running.get(id)
    return c?.total ? Math.min(99, Math.floor(c.bytes / c.total * 100)) : undefined
  }

  /**
   * Somebody needs this source's stream (on this login, if given): it is theirs at once. Returns whether there
   * was one to give.
   */
  giveWay (sourceId: string, login?: number): boolean {
    const c = [...this.running.values()].find((x) =>
      x.channel.sourceId === sourceId && x.slot && (login === undefined || x.slot.login === login))
    if (!c) return false
    this.app.log('info', `saving ${c.schedule.title} from catch-up waits: its stream is needed`)
    this.halt(c)
    return true
  }

  private halt (c: Copy) {
    c.ctrl.abort()
    kill(c.proc)
    c.slot?.release()
    c.slot = null
  }

  /** Taken off the list: stops, and what had arrived is thrown away */
  drop (id: string) {
    const c = this.running.get(id)
    if (c) { c.dropped = true; this.halt(c) }
    rmSync(c?.part ?? this.part(id), { force: true })
  }

  /**
   * Saves one. `channel`: the version of the booked channel that has an archive.
   * `ended` hears how it went, unless it was dropped or the server is stopping.
   */
  start (schedule: Schedule, channel: Channel, pad: { before: number, after: number }, ended: (o: Outcome) => void) {
    // (the minutes before may have left the archive already)
    const from = canCatchup(channel, schedule.start - pad.before) ? schedule.start - pad.before : schedule.start
    const c: Copy = {
      schedule,
      channel,
      from,
      to: schedule.stop + pad.after,
      ctrl: new AbortController(),
      part: this.part(schedule.id),
      slot: null,
      proc: null,
      bytes: 0,
    }
    this.running.set(schedule.id, c)
    this.app.log('info', `saving ${schedule.title} on ${channel.name} from catch-up`)
    void this.run(c)
      .catch((e): Outcome => ({ end: 'failed', error: (e as Error).message }))
      .then((o) => {
        this.halt(c)
        this.running.delete(schedule.id)
        if (c.dropped) { rmSync(c.part, { force: true }); return }
        if (this.closed) return
        const left = c.part !== this.part(schedule.id)
        if (left || o.end === 'done' || (o.end === 'failed' && o.final)) rmSync(c.part, { force: true })
        ended(o)
      })
  }

  private async run (c: Copy): Promise<Outcome> {
    const { limiter } = this.app
    const { sourceId } = c.channel
    const address = archiveUrl(c.channel, this.app.source(sourceId), c.from, c.to)
    mkdirSync(this.recorder.dir, { recursive: true })
    let slot: Slot
    try {
      slot = await limiter.acquire(sourceId, `saving ${c.schedule.title}`, { kind: 'vod', signal: c.ctrl.signal })
    } catch { return { end: 'waits' } }
    if (c.ctrl.signal.aborted) { slot.release(); return { end: 'waits' } }
    c.slot = slot
    const url = slot.url(address)
    const o = kindOf(url) === 'ts' && ENDS_BY_ITSELF.test(url)
      ? await this.download(c, url)
      : await this.convert(c, url)
    if (o.end !== 'done') return c.ctrl.signal.aborted ? { end: 'waits' } : o
    // The provider's part is over: somebody else may have the stream while the file is looked at
    c.slot?.release()
    c.slot = null
    return this.keep(c)
  }

  /** The provider's file as it is, from where it was left off */
  private async download (c: Copy, url: string): Promise<Outcome> {
    const { limiter } = this.app
    const file = c.part
    const have = existsSync(file) ? statSync(file).size : 0
    const signal = c.ctrl.signal
    let res: Response
    try {
      const headers: Record<string, string> = have ? { range: `bytes=${have}-` } : {}
      const publicOnly = this.app.source(c.channel.sourceId)?.publicOnly
      res = await upstream(url, { signal, timeout: 30_000, headers, who: PROVIDER, publicOnly })
    } catch (e) { return { end: 'failed', error: (e as Error).message } }
    const { status } = res
    const said = /^bytes (?:(\d+)-\d+|\*)\/(\d+)/.exec(res.headers.get('content-range') ?? '')
    const letGo = () => { res.body?.cancel().catch(() => undefined) }
    if (status === 416) {
      letGo()
      if (Number(said?.[2]) === have) return { end: 'done' }
      rmSync(file, { force: true })
      return { end: 'failed', error: "Your provider couldn't carry on where it stopped." }
    }
    // Only its beginning may have gone: then what there still is
    const later = status === 404 && !have ? laterStart(c.channel, c.from) : undefined
    if (later && later < c.to && c.slot) {
      letGo()
      c.from = later
      const rest = archiveUrl(c.channel, this.app.source(c.channel.sourceId), c.from, c.to)
      return this.download(c, c.slot.url(rest))
    }
    if (isLimitStatus(status) || (!res.ok && limiter.recentlyFreed(c.channel.sourceId, c.slot?.login))) {
      letGo()
      return { end: 'waits' }
    }
    if (!res.ok || !res.body) {
      letGo()
      return {
        end: 'failed',
        error: status === 404 ? "Your provider's archive doesn't have it." : "Your provider wouldn't hand it over.",
      }
    }
    const type = res.headers.get('content-type') ?? ''
    if (/mpegurl/i.test(type)) { letGo(); return this.convert(c, url) }
    if (/^text\/|json/i.test(type)) {
      letGo()
      return { end: 'failed', error: "Your provider's archive sent no video." }
    }

    const resumes = status === 206 && Number(said?.[1]) === have
    const length = Number(res.headers.get('content-length')) || 0
    c.bytes = resumes ? have : 0
    c.total = length ? c.bytes + length : undefined
    return this.write(c, Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), resumes)
  }

  /** Anything else (HLS, archives that run on into what is on now): ffmpeg copies as much as the programme is long */
  private async convert (c: Copy, url: string): Promise<Outcome> {
    const http = /^https?:/i.test(url)
    const p = c.proc = spawnFfmpeg([
      ...(http ? ['-user_agent', this.app.settings.userAgent, '-rw_timeout', '30000000'] : []),
      '-fflags', '+genpts+discardcorrupt', '-i', url, '-t', String(Math.round((c.to - c.from) / 1000)),
      '-map', '0:v?', '-map', '0:a:0?', '-c', 'copy', '-f', 'mpegts', 'pipe:1',
    ], { label: `saving ${c.schedule.title}`, kind: 'record' })
    const exit = once(p, 'exit') as Promise<[number | null]>
    exit.catch(() => undefined)
    c.bytes = 0
    c.total = undefined
    const o = await this.write(c, p.stdout, false)
    if (o.end !== 'done') { kill(p); return o }
    const [code] = await exit
    if (code === 0) return o
    const said = lastError(p).trim().split('\n').pop() ?? ''
    if (/\b(458|429|509)\b/.test(said)) return { end: 'waits' }
    this.app.log('warn', `saving ${c.schedule.title}: ${said}`)
    return { end: 'failed', error: "Your provider's archive stopped before the end." }
  }

  private async write (c: Copy, body: AsyncIterable<Uint8Array>, append: boolean): Promise<Outcome> {
    const out = createWriteStream(c.part, { flags: append ? 'a' : 'w' })
    let broken: Error | undefined
    out.on('error', (e) => { broken = e })
    let stalled = false
    const stop = () => { c.ctrl.abort(); kill(c.proc) }
    let quiet = setTimeout(() => undefined, 0)
    const heard = () => { clearTimeout(quiet); quiet = setTimeout(() => { stalled = true; stop() }, STALLED) }
    const over = Date.now() + (c.to - c.from) + OVERTIME
    let error = ''
    heard()
    try {
      for await (const chunk of body) {
        heard()
        c.bytes += chunk.length
        if (!out.write(chunk)) await writable(out)
        if (broken || c.ctrl.signal.aborted || Date.now() > over) break
      }
    } catch (e) { error = (e as Error).message }
    clearTimeout(quiet)
    await new Promise<void>((resolve) => {
      if (out.closed) resolve(); else { out.once('close', () => resolve()); out.end() }
    })
    if (broken) return { end: 'failed', error: cantWrite(broken), final: true }
    if (stalled) {
      // (the signal that ended it is the one that says somebody else needs the stream, which nobody does)
      c.ctrl = new AbortController()
      return { end: 'failed', error: 'Your provider stopped sending.' }
    }
    if (c.ctrl.signal.aborted) return { end: 'waits' }
    if (error) return { end: 'failed', error: 'Your provider stopped sending.' }
    return { end: 'done' }
  }

  /**
   * The whole file is here: gives it sound a browser can play, as live recordings have, and puts it with the
   * recordings
   */
  private async keep (c: Copy): Promise<Outcome> {
    const s = c.schedule
    const { part } = c
    if (!existsSync(part) || statSync(part).size < NOTHING) {
      rmSync(part, { force: true })
      return { end: 'failed', error: "Your provider's archive sent no video." }
    }
    const media = await probe(part, { timeout: 30_000 }).catch(() => undefined)
    if (media && !media.video && !media.audio?.length) {
      rmSync(part, { force: true })
      return { end: 'failed', error: "Your provider's archive sent no video." }
    }
    if (c.ctrl.signal.aborted) return { end: 'waits' }
    const file = freeName(this.recorder.dir, s.channelName, s.title, c.from)
    const to = join(this.recorder.dir, file)
    try {
      mkdirSync(dirname(to), { recursive: true })
      if (!(this.wantsAac(media) && await this.withAac(c, part, to))) {
        if (c.ctrl.signal.aborted) { rmSync(to, { force: true }); return { end: 'waits' } }
        renameSync(part, to)
      }
    } catch (e) {
      return { end: 'failed', error: cantWrite(e), final: true }
    }
    const { duration } = media ?? {}
    const wanted = (s.stop - s.start) / 1000
    const short = duration !== undefined && duration < wanted * 0.8
    const error = short
      ? `Your provider only had ${Math.max(1, Math.round(duration / 60))} of its ${Math.round(wanted / 60)} minutes.`
      : undefined
    const rec: Recording = {
      id: uid(), title: s.title, sub: s.sub, desc: s.desc, channelName: s.channelName, channelId: s.channelId,
      started: c.from, ended: c.to, bytes: statSync(to).size, file, status: 'done', archive: true, duration, error,
      sourceId: c.channel.sourceId, group: c.channel.group,
      ...(c.channel.given ? { given: c.channel.given } : {}),
      userId: s.userId, scheduleId: s.id, ruleId: s.ruleId, programmeStart: s.start, programmeStop: s.stop,
      // (a rule records the episode again when it is on again, and doesn't count this one as kept)
      ...(short ? { missing: Math.round(wanted - duration) } : {}),
    }
    this.recorder.add(rec)
    const whole = duration !== undefined && !error && duration > (c.to - c.from) / 1000 - 60
    return { end: 'done', error, whole }
  }

  private wantsAac (media: MediaProbe | undefined) {
    const mode = this.app.settings.audioFix
    const codecs = (media?.audio ?? []).map((a) => a.codec)
    if (mode === 'off' || !ff().ok || !codecs.length) return false
    return mode === 'always' || needsAudioFix(this.taken(codecs))
  }

  /**
   * The sound track a browser's player takes: the first of a kind it knows. That there is AAC further down is no
   * proof that anything is heard, with Dolby before it. (For a live channel: `soundNeedsFix` in stream/ts.ts.)
   */
  private taken (codecs: string[]) {
    return codecs.find((c) => ['aac', 'aac_latm', 'ac3', 'mp2', 'mp3', 'opus'].includes(c)) ?? codecs[0]
  }

  private async withAac (c: Copy, from: string, to: string): Promise<boolean> {
    const p = c.proc = spawnFfmpeg([
      '-y',
      '-fflags',
      '+genpts+discardcorrupt',
      '-i',
      from,
      '-map',
      '0:v?',
      '-map',
      '0:a:0?',
      '-c:v',
      'copy',
      ...audioAacArgs(),
      '-f',
      'mpegts',
      to,
    ], { label: `${c.schedule.title} (audio → AAC)`, kind: 'audio' })
    p.stdout.resume()
    const [code] = await once(p, 'exit') as [number | null]
    if (code === 0 && !c.ctrl.signal.aborted) return true
    rmSync(to, { force: true })
    if (!c.ctrl.signal.aborted) {
      this.app.log(
        'warn',
        `saving ${c.schedule.title}: its sound could not be converted (${lastError(p).trim().split('\n').pop()})`
      )
    }
    return false
  }

  close () {
    this.closed = true
    for (const c of this.running.values()) this.halt(c)
  }
}

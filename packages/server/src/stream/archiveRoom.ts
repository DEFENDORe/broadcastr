// A provider that says it is full when a programme is asked of its archive, though nothing plays. It is waited for, as
// a channel is (HttpTsInput in inputs.ts), by the same count of refusals: whatever was asked last on that login, a
// channel or this. The player is told, and says so. What it counts says little about when that is over: one counted a
// programme for five minutes after it ended, and mostly gave the next one all the while. So it is asked itself, too.

import type { App } from '../app'
import { countedOn, hasRoom } from '../import/xtream'
import { untilRoom } from './room'

/** It is asked for this long (ms). A browser hangs up by itself after five minutes without an answer. */
const PATIENCE = 240_000
/** For this long (ms) it is asked every ten seconds at least: it was seen to be over within a minute or so */
const SOON = 120_000
/** A wait longer than this (ms) is worth telling somebody about */
const LONG = 3000

export class ArchiveRoom {
  private since = 0
  private times = 0
  /** The provider said that a stream was free, and refused all the same: what it says there is no use */
  private misled = false

  constructor (private app: App, private of: {
    sourceId: string
    login: number
    /** Who waits: a profile's player */
    userId?: string
    lane: string
    /** They have gone, or want something else */
    signal: AbortSignal
  }) {}

  /** Waits until the provider may be asked: at once, unless it said a moment ago that it is full */
  async ready () {
    const { sourceId, login, signal } = this.of
    const ms = this.app.limiter.channelAskIn(sourceId, login, !this.since || Date.now() - this.since < SOON)
    if (!ms || signal.aborted) return
    if (ms > LONG) this.tell(true)
    const free = () => hasRoom(this.app.source(sourceId), login)
    if (await untilRoom(ms, () => signal.aborted, this.misled ? undefined : free)) this.misled = true
  }

  /** It is full: waits until it may be asked again. False: that has gone on for long enough. */
  async refused (status: number): Promise<boolean> {
    const { limiter } = this.app
    const { sourceId, login } = this.of
    limiter.channelRefused(sourceId, login, status)
    if (!this.since) void this.note(status)
    this.since ||= Date.now()
    // (with another stream of ours really open there, it isn't one that has ended)
    if (++this.times > 1 && limiter.inUse(sourceId, login) > 1) return false
    if (Date.now() - this.since > PATIENCE) return false
    // (said from the second time on: the first is often over before anybody has read it)
    if (this.times > 1) this.tell(true)
    await this.ready()
    return !this.of.signal.aborted
  }

  /** For the log: what is known at that moment of why it says so */
  private async note (status: number) {
    const { sourceId, login } = this.of
    const quiet = Math.round(this.app.limiter.quietFor(sourceId) / 1000)
    const n = await countedOn(this.app.source(sourceId), login).catch(() => undefined)
    const counts = n ? `It counts ${n.active} of ${n.most}` : "It doesn't say how many it counts"
    const ended = Number.isFinite(quiet) ? `the last stream here ended ${quiet} s before` : 'nothing had played here'
    this.app.log('info', `catch-up refused as full (${status}). ${counts}; ${ended}`)
  }

  /** The programme comes */
  came () {
    this.app.limiter.gave(this.of.sourceId, this.of.login)
    this.tell(false)
  }

  private told = false
  private tell (waiting: boolean) {
    const { userId, lane, signal } = this.of
    if (!lane || signal.aborted || waiting === this.told) return
    this.told = waiting
    this.app.events.send({ type: 'archive', lane, waiting }, userId)
  }
}

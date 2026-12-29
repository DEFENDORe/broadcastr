// Looking inside a film before anybody presses Play. How it is to be played depends on what is in its
// file, and finding that out from a provider takes a connection of its own: opened, read, closed, and
// then a wait until the provider has forgotten it. So that is done while its page is open, with a
// stream nobody is using, and given up the moment somebody else needs one. Once Play is pressed the
// look is part of playing, and is finished like any other.

import type { MediaProbe } from '@broadcastr/core/types'
import { MINUTE } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Slot } from '../net/limiter'
import { overOneConnection } from './oneConnection'
import { probe } from './probe'
import type { VodItem } from './vodItem'

/** A file that couldn't be read is left alone this long (Play still tries it) */
const AFTER_FAILURE = 10 * MINUTE

interface Look {
  sourceId: string
  ctrl: AbortController
  slot?: Slot
  answer: Promise<MediaProbe | undefined>
  /** Pages it is for. When the last one closes, so does the connection. */
  pages: number
  /** Players that wait for the answer: with any, it no longer gives way */
  players: number
  /** The device of the last of them, which gets the connection the look was over */
  device?: string
  /** Found out, or not to be */
  over?: boolean
}

export class LookAhead {
  private looks = new Map<string, Look>()
  private failed = new Map<string, number>()
  /** Set by the server: does a recording need this source's stream shortly? */
  recordsSoon: (sourceId: string) => boolean = () => false

  constructor (
    private app: App,
    private keep: (id: string, m: MediaProbe) => void,
    /** Hands the stream on to the player that waited for this (filmLanes.ts), or gives it back */
    private handOn: (slot: Slot, device?: string) => void = (slot) => slot.release(),
  ) {}

  /** What is in a file, if there is a stream to spare for finding out. `page`: ends when its page is closed. */
  async look (it: VodItem, page: AbortSignal): Promise<MediaProbe | undefined> {
    if (page.aborted) return undefined
    const l = this.looks.get(it.id) ?? this.begin(it)
    if (!l) return undefined
    l.pages++
    page.addEventListener('abort', () => { l.pages--; this.wanted(l) }, { once: true })
    return l.answer
  }

  /** Play was pressed. What is being found out about this one already, if it is. `gone`: the player went elsewhere. */
  join (id: string, gone?: AbortSignal, device?: string): Promise<MediaProbe | undefined> | undefined {
    const l = this.looks.get(id)
    if (!l) return undefined
    l.players++
    l.device = device
    gone?.addEventListener('abort', () => { l.players--; this.wanted(l) }, { once: true })
    return l.answer
  }

  private wanted (l: Look) { if (!l.pages && !l.players && !l.over) this.stop(l) }

  /** Is this source's stream in use for this, and free for whoever needs it? */
  using (sourceId: string) { return !!this.holding(sourceId) }

  /** Somebody needs this source's stream (on this login, if given). Returns whether there was one to give. */
  giveWay (sourceId: string, login?: number): boolean {
    const l = this.holding(sourceId, login)
    if (l) this.stop(l)
    return !!l
  }

  private holding (sourceId: string, login?: number) {
    return [...this.looks.values()].find((l) =>
      l.sourceId === sourceId && !l.players && l.slot && (login === undefined || l.slot.login === login))
  }

  private begin (it: VodItem): Look | undefined {
    const { limiter } = this.app
    if (Date.now() - (this.failed.get(it.id) ?? -Infinity) < AFTER_FAILURE) return undefined
    // One at a time on each source, whoever is looking around
    if ([...this.looks.values()].some((l) => l.sourceId === it.sourceId)) return undefined
    if (!it.local) {
      const limit = limiter.limitFor(it.sourceId)
      if ((limit && limiter.inUse(it.sourceId) >= limit) || this.recordsSoon(it.sourceId)) return undefined
    }
    const l: Look = {
      sourceId: it.sourceId,
      ctrl: new AbortController(),
      answer: Promise.resolve(undefined),
      pages: 0,
      players: 0,
    }
    this.looks.set(it.id, l)
    l.answer = this.run(it, l)
      .catch((e) => {
        if (l.ctrl.signal.aborted) return undefined
        this.failed.set(it.id, Date.now())
        this.app.log('info', `could not look into ${it.title} ahead of time: ${(e as Error).message}`)
        return undefined
      })
      .finally(() => {
        l.over = true
        if (l.slot && l.players > 0 && !this.failed.has(it.id)) this.handOn(l.slot, l.device)
        else l.slot?.release()
        l.slot = undefined
        if (this.looks.get(it.id) === l) this.looks.delete(it.id)
      })
    return l
  }

  private async run (it: VodItem, l: Look) {
    const { signal } = l.ctrl
    if (!it.local) {
      l.slot = await this.app.limiter.spare(it.sourceId, 'looking into ' + it.title, 'probe', signal)
      if (!l.slot) return undefined
    }
    const m = await probe(l.slot ? await overOneConnection(l.slot, it.input) : it.input, {
      userAgent: this.app.settings.userAgent,
      timeout: 20_000,
      signal,
    })
    this.keep(it.id, m)
    return m
  }

  private stop (l: Look) {
    // (ffprobe takes a moment to end, and the next page may be open by then)
    for (const [id, x] of this.looks) if (x === l) this.looks.delete(id)
    l.ctrl.abort()
    l.slot?.release()
    l.slot = undefined
  }
}

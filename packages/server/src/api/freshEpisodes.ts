// The episodes of an Xtream provider's shows, for other apps: asked for when there are none, and again when the
// provider has changed the show since. Some apps ask about every show they list, one right after the other: the
// provider is asked for one at a time, at an easy pace, and left alone for a while when it doesn't answer.

import type { Series } from '@broadcastr/core/types'
import { Pace } from '../net/pace'

const DAY = 86400_000
const PER_SECOND = 2
/** After a failure, a show that has its episodes isn't asked for again for so long … */
const LEFT_ALONE = 10 * 60_000
/** … and one that has none for so long, as somebody is waiting to see it */
const NOT_AT_ONCE = 10_000
/** An app gets what is there after this long, and the new ones the next time; with nothing there it waits longer */
const WAITS = 4000
const WAITS_FOR_ANY = 20_000
/** More shows than this in line: those that have episodes do with them */
const LONG_LINE = 20

type Show = Pick<Series, 'id' | 'sourceId' | 'added'>

/** One provider: what is being asked for, in line, and when it last failed */
interface Line { shows: Map<string, Promise<void>>, last: Promise<void>, pace: Pace, failed: number }

export class FreshEpisodes {
  private lines = new Map<string, Line>()
  /** Shows asked for since the start, and what the provider said then of when they changed */
  private asked = new Map<string, { at: number, added?: number }>()

  constructor (private waits = WAITS, private waitsForAny = WAITS_FOR_ANY) {}

  /**
   * Whether the provider may have others than there are. `loaded`: when they were last fetched. (Its clock may be
   * ahead of ours: what was asked for since it said so isn't asked for again before a day is over.)
   */
  private old (x: Show, loaded = 0) {
    const asked = this.asked.get(x.id)
    if (asked && asked.added === x.added && Date.now() - asked.at < DAY) return false
    return x.added ? x.added > loaded : Date.now() - loaded > DAY
  }

  /** Returns when the episodes are as new as they will be now: fetched (`load`), not needed, or not to be had */
  async ready (x: Show, have: boolean, loaded: number | undefined, load: () => Promise<unknown>): Promise<void> {
    if (have && !this.old(x, loaded)) return
    let line = this.lines.get(x.sourceId)
    if (!line) {
      line = { shows: new Map(), last: Promise.resolve(), pace: new Pace(PER_SECOND), failed: 0 }
      this.lines.set(x.sourceId, line)
    }
    const leaveIt = () => Date.now() - line.failed < (have ? LEFT_ALONE : NOT_AT_ONCE)
    let asking = line.shows.get(x.id)
    if (!asking) {
      if (leaveIt() || (have && line.shows.size >= LONG_LINE)) return
      asking = line.last = line.last.then(async () => {
        // (it may have failed for the one before)
        if (leaveIt()) return
        await line.pace.turn()
        try {
          await load()
          this.asked.set(x.id, { at: Date.now(), added: x.added })
          line.failed = 0
        } catch { line.failed = Date.now() }
      }).finally(() => { line.shows.delete(x.id) })
      line.shows.set(x.id, asking)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const enough = new Promise<void>((r) => { timer = setTimeout(r, have ? this.waits : this.waitsForAny) })
    await Promise.race([asking, enough])
    clearTimeout(timer)
  }
}

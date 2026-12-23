// The programmes no guide here says anything of (import/kinds.ts): TMDB is asked what they are, the most frequent
// titles first, one at a time and in no hurry. What it said is kept with everything else of TMDB's, and goes when
// that does (Meta.forgetOld).

import {
  bareTitle, kindKey, kindOfTmdb, longEnough, nothingOn, type Kind, type TmdbHit,
} from '@broadcastr/core/lib/genre'
import { HOUR } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Meta } from './meta'

const DAY = 24 * HOUR
const MINUTE = 60_000
/** Titles asked for in a day: a big guide has ten thousand nobody knows, most of them on once */
const A_DAY = 2000
/** Between two questions (ms): posters somebody is looking at come first */
const GAP = 400
/** After a guide was read: others are often read right after it */
const SOON = 5000
/** How long an answer is good for, and how long TMDB not knowing a title is */
const KNOWN = 100 * DAY
const UNKNOWN = 30 * DAY
/** What was found shows in the guide this often: every page that has it open reads it again */
const TELL_EVERY = 5 * MINUTE

interface Kept { at: number, kind: Kind | null }
interface Title { title: string, minutes: number, rows: { id: number, title: string, minutes: number }[] }

export class Kinds {
  private timer: ReturnType<typeof setTimeout> | undefined
  private busy = false
  private again = false
  private closed = false
  private asked: number[] = []

  constructor (private app: App, private meta: Meta) {}

  /** Titles may have come that nobody knows */
  soon (after = SOON) {
    if (this.closed) return
    if (this.busy) { this.again = true; return }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.busy = true
      this.look().catch((e) => {
        if (!this.closed) this.app.log('warn', `asking TMDB what is in the guide stopped: ${(e as Error).message}`)
      }).finally(() => {
        this.busy = false
        if (this.again) { this.again = false; this.soon() }
      })
    }, after)
    this.timer.unref?.()
  }

  close () { this.closed = true; clearTimeout(this.timer) }

  /** What is on in the next days and has no kind, by title, the most frequent first */
  private unknown (): [string, Title][] {
    const now = Date.now()
    const titles = new Map<string, Title>()
    // (in the file's own order: through an index the rows come from all over it)
    for (const r of this.app.db.all<{ id: number, title: string, start: number, stop: number }>(
      'SELECT id, title, start, stop FROM programmes NOT INDEXED WHERE genre IS NULL AND stop > ? AND start < ?',
      now, now + 3 * DAY
    )) {
      if (nothingOn(r.title)) continue
      const key = kindKey(r.title)
      if (key.length < 2) continue
      const minutes = (r.stop - r.start) / MINUTE
      const t = titles.get(key)
      if (t) t.rows.push({ id: r.id, title: r.title, minutes })
      else titles.set(key, { title: bareTitle(r.title), minutes, rows: [{ id: r.id, title: r.title, minutes }] })
    }
    return [...titles].sort((a, b) => b[1].rows.length - a[1].rows.length)
  }

  private async look () {
    if (!this.meta.on) return
    let found: [Kind, Title][] = []
    let told = Date.now()
    let count = 0
    const tell = () => {
      told = Date.now()
      if (!found.length || this.closed) return
      // (a guide may have been read again meanwhile, and a number be another programme's by now)
      const set = this.app.db.stmt('UPDATE programmes SET genre = ? WHERE id = ? AND title = ? AND genre IS NULL')
      this.app.db.tx(() => {
        for (const [kind, t] of found) {
          for (const r of t.rows) if (longEnough(kind, r.minutes)) set.run(kind, r.id, r.title)
        }
      })
      found = []
      this.app.changed(['programmes'])
    }
    try {
      for (const [key, t] of this.unknown()) {
        const kept = this.meta.cacheGet<Kept>('kind:' + key)
        let kind = kept?.kind
        if (!kept || Date.now() - kept.at > (kept.kind ? KNOWN : UNKNOWN)) {
          this.asked = this.asked.filter((at) => at > Date.now() - DAY)
          if (this.asked.length >= A_DAY) continue
          if (this.closed || !this.meta.on) return
          this.asked.push(Date.now())
          const r = await this.meta.tmdb<{ results?: TmdbHit[] }>(
            '/search/multi', { query: t.title.slice(0, 100), include_adult: 'false' }
          )
          if (this.closed) return
          kind = kindOfTmdb(Array.isArray(r.results) ? r.results : [], t.title, t.minutes) ?? null
          this.meta.cachePut('kind:' + key, { at: Date.now(), kind } satisfies Kept)
          await new Promise((done) => setTimeout(done, GAP))
        }
        if (kind) { found.push([kind, t]); count++ }
        if (Date.now() - told > TELL_EVERY) tell()
      }
    } finally {
      tell()
      if (count && !this.closed) this.app.log('info', `TMDB said what ${count} titles in the guide are`)
    }
  }
}

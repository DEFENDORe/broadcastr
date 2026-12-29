// The programmes no guide here says anything of (import/kinds.ts): TMDB is asked what they are, the most frequent
// titles first, one at a time and in no hurry. What it said is kept with everything else of TMDB's, and goes when
// that does (Meta.forgetOld).

import {
  bareTitle, kindKey, kindOfTmdb, longEnough, nothingOn, type Kind, type TmdbHit,
} from '@broadcastr/core/lib/genre'
import { HOUR } from '@broadcastr/core/lib/util'
import { setImmediate as soon } from 'node:timers/promises'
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
/** Programmes read at a time, titles gone through and programmes written at a time: the streams wait for each lot */
const READ = 5000
const TITLES = 200
const WRITTEN = 500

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

  /**
   * What is on in the next days and has no kind, by title, the most frequent first. A big guide is a million rows
   * and more: a few thousand at a time, and everything else has its turn in between.
   */
  private async unknown (): Promise<[string, Title][]> {
    const now = Date.now()
    const titles = new Map<string, Title>()
    // (in the file's own order: through an index the rows come from all over it)
    for (let from = 0; !this.closed;) {
      const next = this.app.db.get<{ id: number | null }>('SELECT MIN(id) AS id FROM programmes WHERE id >= ?', from)?.id
      if (next == null) break
      from = next + READ
      for (const r of this.app.db.all<{ id: number, title: string, start: number, stop: number }>(
        `SELECT id, title, start, stop FROM programmes
         WHERE id >= ? AND id < ? AND genre IS NULL AND +stop > ? AND +start < ?`,
        next, from, now, now + 3 * DAY
      )) {
        if (nothingOn(r.title)) continue
        const key = kindKey(r.title)
        if (key.length < 2) continue
        const minutes = (r.stop - r.start) / MINUTE
        const t = titles.get(key)
        if (t) t.rows.push({ id: r.id, title: r.title, minutes })
        else titles.set(key, { title: bareTitle(r.title), minutes, rows: [{ id: r.id, title: r.title, minutes }] })
      }
      await soon()
    }
    return [...titles].sort((a, b) => b[1].rows.length - a[1].rows.length)
  }

  private async look () {
    if (!this.meta.on) return
    let found: [Kind, Title][] = []
    let told = Date.now()
    let count = 0
    const tell = async () => {
      told = Date.now()
      const rows = found.flatMap(([kind, t]) => t.rows.filter((r) => longEnough(kind, r.minutes))
        .map((r) => ({ kind, id: r.id, title: r.title })))
      found = []
      if (!rows.length) return
      for (let i = 0; i < rows.length && !this.closed; i += WRITTEN) {
        // (a guide may have been read again meanwhile, and a number be another programme's by now)
        const set = this.app.db.stmt('UPDATE programmes SET genre = ? WHERE id = ? AND title = ? AND genre IS NULL')
        this.app.db.tx(() => { for (const r of rows.slice(i, i + WRITTEN)) set.run(r.kind, r.id, r.title) })
        await soon()
      }
      if (!this.closed) this.app.changed(['programmes'])
    }
    let n = 0
    try {
      for (const [key, t] of await this.unknown()) {
        // (most of them were asked about on other days: what was kept is read without a pause otherwise)
        if (++n % TITLES === 0) await soon()
        if (this.closed) return
        const kept = this.meta.cacheGet<Kept>('kind:' + key)
        let kind = kept?.kind
        if (!kept || Date.now() - kept.at > (kept.kind ? KNOWN : UNKNOWN)) {
          this.asked = this.asked.filter((at) => at > Date.now() - DAY)
          if (this.asked.length >= A_DAY) continue
          if (this.closed || !this.meta.on) return
          this.asked.push(Date.now())
          const r = await this.meta.tmdb.get<{ results?: TmdbHit[] }>(
            '/search/multi', { query: t.title.slice(0, 100), include_adult: 'false' }
          )
          if (this.closed) return
          kind = kindOfTmdb(Array.isArray(r.results) ? r.results : [], t.title, t.minutes) ?? null
          this.meta.cachePut('kind:' + key, { at: Date.now(), kind } satisfies Kept)
          await new Promise((done) => setTimeout(done, GAP))
        }
        if (kind) { found.push([kind, t]); count++ }
        if (Date.now() - told > TELL_EVERY) await tell()
      }
    } finally {
      await tell()
      if (count && !this.closed) this.app.log('info', `TMDB said what ${count} titles in the guide are`)
    }
  }
}

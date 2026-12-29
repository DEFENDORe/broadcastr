// What the guides say: a channel's programmes, what is on now, and searching for something that is still to come.

import type { Channel, Programme } from '@broadcastr/core/types'
import { HOUR } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Catalog } from './catalog'
import type { Guides } from './guides'
import { SMALL, programmesCalled, programmesWith, type Called } from './guideWords'
import type { Viewer } from './viewer'
import { PROGRAMME_COLS, toProgramme } from '../db/rows'
import { HttpError } from '../http/router'

export class Programmes {
  constructor (
    private app: App,
    private catalog: Catalog,
    private guides: Guides,
    /** The channels a viewer has, by the guide they use */
    private channelsByGuide: (viewer: Viewer) => Map<string, Channel[]>
  ) {}
  private get db () { return this.app.db }

  /** What is to come under each of these titles, the soonest first: looked for in a thread of its own */
  called (asked: Called[]): Promise<Programme[][]> {
    const after = Date.now()
    if (this.smallGuide()) return (async () => programmesCalled(this.db, asked, after))()
    return this.catalog.aside({ job: 'called', asked, after }, new AbortController().signal)
  }

  /** Is the guide so small that a search in it takes less than handing it to another thread? */
  private smallGuide () {
    const { n } = this.db.get<{ n: number | null }>(
      'SELECT (SELECT MAX(id) FROM programmes) - (SELECT MIN(id) FROM programmes) AS n'
    )!
    return (n ?? 0) < SMALL
  }

  /** What each asker is searching for just now: one thing at a time, the newest */
  private searches = new Map<string, { give: AbortController, over: Promise<unknown> }>()

  /**
   * The same for somebody who searches: in a thread of its own (data/guideWords.ts). Whoever types on (`who`) wants
   * only the last one: the one before is given up, and waited for, as the database can't be stopped in the middle.
   */
  private async programmesFound (said: string, after: number, limit: number, who: string, signal?: AbortSignal) {
    const last = this.searches.get(who)
    last?.give.abort()
    const give = new AbortController()
    const end = () => give.abort()
    if (signal?.aborted) end()
    signal?.addEventListener('abort', end, { once: true })
    const found = (async () => {
      try {
        await last?.over
        give.signal.throwIfAborted()
        if (this.smallGuide()) return programmesWith(this.db, said, after, limit)
        return await this.catalog.aside<Programme[]>({ job: 'search', said, after, limit }, give.signal)
      } catch (e) {
        throw give.signal.aborted ? new HttpError(409, 'Another search took the place of this one.', 'overtaken') : e
      }
    })()
    const mine = { give, over: found.then(() => undefined, () => undefined) }
    this.searches.set(who, mine)
    try { return await found } finally {
      signal?.removeEventListener('abort', end)
      if (this.searches.get(who) === mine) this.searches.delete(who)
    }
  }

  /** `who`: whose search it is, for the next one of theirs to take its place */
  async search (viewer: Viewer, q: string, limit = 50, who = viewer.id, signal?: AbortSignal) {
    const words = q.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 0)
    if (!words.length || q.trim().length < 3) return []
    const now = Date.now()
    // Every word narrows the search in the database. (Only the first used to, and the list was cut
    // at 3000 before the others were looked at: "the simpsons" found the next 3000 programmes with
    // "the" in them and then, often, nothing.) Words with accents are left to the check below:
    // the database only ignores case for plain letters.
    const rows = await this.programmesFound(words.slice(0, 6).join(' '), now, 3000, who, signal)
    // (what the channel list leaves out isn't found here either: as it is now, and not when the search began)
    const all = this.channelsByGuide(viewer)
    const channelsOf = (key: string) => all.get(key) ?? []
    const inTitle: Programme[] = []
    const inDesc: Programme[] = []
    for (const p of rows) {
      if (!channelsOf(p.epgKey).length) continue
      const t = (p.title + ' ' + (p.sub ?? '')).toLowerCase()
      if (words.every((w) => t.includes(w))) inTitle.push(p)
      else if (p.desc && words.every((w) => p.desc!.toLowerCase().includes(w))) inDesc.push(p)
    }
    const hits = [...inTitle, ...inDesc.slice(0, Math.max(0, limit - inTitle.length))].sort((a, b) => a.start - b.start)
    const out: { p: Programme, channels: Channel[] }[] = []
    const dedupe = new Map<string, { p: Programme, channels: Channel[] }>()
    for (const p of hits) {
      const k = p.start + '|' + p.title.toLowerCase()
      const chans = channelsOf(p.epgKey)
      const prev = dedupe.get(k)
      if (prev) {
        for (const c of chans) if (!prev.channels.some((x) => x.id === c.id)) prev.channels.push(c)
        continue
      }
      const hit = { p, channels: [...chans] }
      dedupe.set(k, hit)
      out.push(hit)
      if (out.length >= limit) break
    }
    return out
  }

  /** Programmes for these guide channels between from and to (the guide loads what's on screen). */
  programmes (keys: string[], from: number, to: number): Record<string, Programme[]> {
    const out: Record<string, Programme[]> = {}
    const st = this.db.stmt(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start < ? AND start >= ? ORDER BY start`
    )
    for (const k of keys) {
      // Programmes can start up to a day before `from` and still be on
      const rows = (st.all(k, to, from - 24 * HOUR) as Record<string, unknown>[]).map(toProgramme).filter((p) =>
        p.stop > from)
      out[k] = normalize(rows)
    }
    return out
  }

  /** What each of these guide channels says is on now (null: nothing) */
  onNow (keys: string[]) {
    const out: Record<string, Pick<Programme, 'title' | 'sub' | 'start' | 'stop'> | null> = {}
    for (const key of keys) {
      const p = this.current(key)
      out[key] = p ? { title: p.title, sub: p.sub, start: p.start, stop: p.stop } : null
    }
    return out
  }

  /** The same of every guide channel there is, as words to search: its title, and what the episode or game is called */
  async allOnNow () {
    const out: Record<string, string> = {}
    const now = Date.now()
    const st = this.db.stmt(
      'SELECT title, sub FROM programmes WHERE epg_key = ? AND start <= ? AND stop > ? ORDER BY start DESC LIMIT 1'
    )
    for (const [i, { key }] of this.guides.allGuideChannels().entries()) {
      if (i % 500 === 499) await new Promise((r) => setImmediate(r)) // (thousands: let live streams breathe)
      const p = st.get(key, now, now) as { title: string, sub: string | null } | undefined
      if (p) out[key] = p.sub ? `${p.title} · ${p.sub}` : p.title
    }
    return out
  }

  /** A guide channel's programmes that begin in this time */
  between (epgKey: string, from: number, to: number): Programme[] {
    return this.db.all(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start >= ? AND start <= ? ORDER BY start`,
      epgKey, from, to
    ).map(toProgramme)
  }

  current (epgKey: string, at = Date.now()): Programme | undefined {
    const r = this.db.get(
      `SELECT ${PROGRAMME_COLS} FROM programmes WHERE epg_key = ? AND start <= ? AND stop > ? ORDER BY start DESC LIMIT 1`,
      epgKey, at, at
    )
    return r ? toProgramme(r) : undefined
  }
}

/** Sort, drop duplicates, clip overlaps. */
function normalize (list: Programme[]): Programme[] {
  const out: Programme[] = []
  for (const p of list) {
    const prev = out[out.length - 1]
    if (prev) {
      if (p.start === prev.start) continue
      if (prev.stop > p.start) out[out.length - 1] = { ...prev, stop: p.start }
    }
    if (p.stop > p.start) out.push(p)
  }
  return out
}

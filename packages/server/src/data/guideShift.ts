// One channel of a guide whose times are off: a "+1" channel matched to the guide of the channel it repeats, or a
// guide that has one channel in another time zone. An admin says by how many minutes, for everybody. What is in
// the guide now is moved at once, and what is read later is moved as it is read (import/xmltv.ts). A whole guide
// that is off says so itself (`shift` of the guide), and is read again.

import { MINUTE } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { HttpError } from '../http/router'

/** Further off than any time zone is from another */
const MOST_MINUTES = 14 * 60

export const minutesOff = (x: unknown) =>
  Math.max(-MOST_MINUTES, Math.min(MOST_MINUTES, Math.round(Number(x) || 0)))

export class GuideShifts {
  /** Whether that guide is being read just now (set by the server) */
  reading: (guideId: string) => boolean = () => false
  /** Run after a channel's programmes moved: what is booked follows them */
  afterShift = new Set<() => void>()

  constructor (private app: App) {}
  private get db () { return this.app.db }

  all () {
    return new Map(this.db.all<{ key: string, minutes: number }>('SELECT key, minutes FROM epg_shifts')
      .map((r) => [r.key, r.minutes]))
  }

  of (epgKey: string) {
    return this.db.get<{ minutes: number }>('SELECT minutes FROM epg_shifts WHERE key = ?', epgKey)?.minutes ?? 0
  }

  get count () { return Number(this.db.get<{ n: number }>('SELECT COUNT(*) n FROM epg_shifts')?.n ?? 0) }

  set (epgKey: string, minutes: unknown) {
    const cut = epgKey.indexOf('|')
    const guide = epgKey.slice(0, Math.max(0, cut))
    if (cut < 1 || guide === 'event' || !this.db.get('SELECT 1 FROM epg_channels WHERE id = ?', epgKey)) {
      throw new HttpError(404, 'That guide channel is no longer there.')
    }
    if (this.reading(guide)) {
      throw new HttpError(409, 'This guide is being read just now. Try again when that is done.')
    }
    const to = minutesOff(minutes)
    const by = (to - this.of(epgKey)) * MINUTE
    if (!by) return
    this.db.tx(() => {
      if (to) this.db.run('INSERT OR REPLACE INTO epg_shifts (key, minutes) VALUES (?, ?)', epgKey, to)
      else this.db.run('DELETE FROM epg_shifts WHERE key = ?', epgKey)
      this.db.run('UPDATE programmes SET start = start + ?, stop = stop + ? WHERE epg_key = ?', by, by, epgKey)
    })
    this.app.changed(['programmes', 'epg', 'shifts'])
    this.afterShift.forEach((f) => f())
  }

  /** Every channel on time again (a whole guide's own shift is left) */
  clear () {
    const all = [...this.all()]
    if (all.some(([key]) => this.reading(key.slice(0, key.indexOf('|'))))) {
      throw new HttpError(409, 'A guide is being read just now. Try again when that is done.')
    }
    this.db.tx(() => {
      for (const [key, minutes] of all) {
        const by = -minutes * MINUTE
        this.db.run('UPDATE programmes SET start = start + ?, stop = stop + ? WHERE epg_key = ?', by, by, key)
      }
      this.db.run('DELETE FROM epg_shifts')
    })
    this.app.changed(['programmes', 'epg', 'shifts'])
    this.afterShift.forEach((f) => f())
  }
}

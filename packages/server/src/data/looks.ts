// What an admin calls a channel, and the picture it has, where the provider's are wrong or ugly: for everybody,
// and for every version of the channel, as they are one row wherever channels are listed. Kept by channel, so it
// outlives an import; the names the channels have now come along, so that a version the provider adds later is
// called the same. Channels get them where they are made (`toChannel`).

import type { Channel } from '@broadcastr/core/types'
import { versionKey } from '@broadcastr/core/lib/variants'
import { channelNames } from '@broadcastr/core/lib/epgMatch'
import type { App } from '../app'
import { copyRow, setLooks, type Look } from '../db/rows'
import { HttpError } from '../http/router'

const LONGEST_NAME = 120
const LONGEST_ADDRESS = 2000
/** How many pictures are offered for a channel */
const OFFERED = 18

export class Looks {
  constructor (private app: App) { this.read() }
  private get db () { return this.app.db }
  private v = ''

  /** Hands what is stored to where channels are made. Again after an import: the names may be others now. */
  read () {
    const v = this.app.v('channels', 'looks')
    if (v === this.v) return
    this.v = v
    const byId = new Map<string, Look>()
    const byKey = new Map<string, Look>()
    for (const r of this.db.all<{ channel_id: string, name: string | null, logo: string | null }>(
      'SELECT channel_id, name, logo FROM chan_looks'
    )) byId.set(r.channel_id, { ...(r.name ? { name: r.name } : {}), ...(r.logo ? { logo: r.logo } : {}) })
    if (byId.size) {
      for (const r of this.db.all<{ id: string, source_id: string, name: string }>(
        'SELECT c.id, c.source_id, c.name FROM chan_looks l JOIN channels c ON c.id = l.channel_id'
      )) byKey.set(versionKey({ sourceId: r.source_id, name: r.name }), byId.get(r.id)!)
    }
    setLooks(byId, byKey)
  }

  get count () { return Number(this.db.get<{ n: number }>('SELECT COUNT(*) n FROM chan_looks')?.n ?? 0) }

  /**
   * A channel, given as all its versions: only what is given changes, and null or nothing in it is the provider's
   * own again
   */
  set (ids: string[], look: { name?: unknown, logo?: unknown }) {
    const text = (x: unknown, most: number) => (typeof x === 'string' ? x.trim().slice(0, most) : '')
    const name = 'name' in look ? text(look.name, LONGEST_NAME) : undefined
    const logo = 'logo' in look ? text(look.logo, LONGEST_ADDRESS) : undefined
    if (logo && !/^https?:\/\//i.test(logo)) {
      throw new HttpError(400, 'A picture needs an address that begins with http:// or https://')
    }
    this.db.tx(() => {
      for (const id of ids) {
        const had = this.db.get<{ name: string | null, logo: string | null }>(
          'SELECT name, logo FROM chan_looks WHERE channel_id = ?', id
        )
        const next = { name: name ?? had?.name ?? '', logo: logo ?? had?.logo ?? '' }
        if (!next.name && !next.logo) this.db.run('DELETE FROM chan_looks WHERE channel_id = ?', id)
        else {
          this.db.run(
            'INSERT OR REPLACE INTO chan_looks (channel_id, name, logo) VALUES (?, ?, ?)',
            id, next.name || null, next.logo || null
          )
        }
      }
    })
    this.changed()
  }

  clear () { this.db.run('DELETE FROM chan_looks'); this.changed() }

  private changed () {
    this.app.changed(['looks', 'channels'])
    this.read()
  }

  /**
   * Pictures a channel could have: those of channels called the same, at any provider. `names`: what it is
   * called, by its provider and by hand.
   */
  pictures (names: string[], own: string | undefined): string[] {
    const sure = (name: string) => channelNames(name).filter((n) => !n.startsWith('~'))
    const wanted = new Set(names.flatMap(sure))
    const found = new Set<string>(own ? [own] : [])
    if (!wanted.size) return [...found]
    for (const r of this.db.stmt('SELECT DISTINCT name, logo FROM channels WHERE logo IS NOT NULL').iterate() as
      Iterable<{ name: string, logo: string }>) {
      if (found.has(r.logo) || !sure(r.name).some((n) => wanted.has(n))) continue
      found.add(r.logo)
      if (found.size >= OFFERED) break
    }
    return [...found]
  }
}

/** A channel as its provider has it: for whatever goes by the name it was given */
export const asGiven = <T extends Pick<Channel, 'name' | 'given'>>(c: T): T =>
  (c.given ? copyRow(c, { name: c.given } as Partial<T>) : c)

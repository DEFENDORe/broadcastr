// Parental controls: a PIN, channels and categories locked behind it,
// and kids profiles limited by age rating.
//
// - The PIN is set by an admin and stored as a hash. Without a PIN nothing is locked.
// - Locked channels and categories still show (with a lock); playing one asks for the PIN, and a
//   right PIN unlocks this sign-in for a while. Apps that can't ask (Xtream, M3U, HDHomeRun clients)
//   simply don't get locked content.
// - Kids profiles: anything adult is hidden, as are movies and shows rated above the profile's limit.
// - The PIN also guards profiles: going into a grown-up profile that has no password of its own
//   (or from the desktop app, which skips passwords) needs it, so a kids profile can't just switch out.

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { Channel, Movie, Series } from '@broadcastr/core/types'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import type { Joins } from './joins'
import type { App } from '../app'
import { HttpError } from '../http/router'

const scryptAsync = promisify(scrypt) as (pin: string, salt: string, len: number) => Promise<Buffer>

/**
 * Whether a profile may hear of something at all: nothing that is in a category for adults reaches a kids profile,
 * its title included. `x`: the channel, or whatever else was made from one and knows its group.
 */
export const fitFor = (who: { kids?: boolean } | undefined, x: { group?: string } | undefined) =>
  !(who?.kids && ADULT.test(x?.group ?? ''))

interface Locks { channels: string[], groups: string[] }
interface PinRecord { salt: string, hash: string }

/** Age-rating labels (US, Canada, UK, TV) → 1 all ages, 2 kids, 3 teens, 4 adults */
const LEVELS: Record<string, number> = {
  G: 1, 'TV-Y': 1, 'TV-G': 1, U: 1, C: 1, E: 1, 'ALL': 1, '0': 1,
  PG: 2, 'TV-Y7': 2, 'TV-Y7-FV': 2, 'TV-PG': 2, C8: 2, '8+': 2, '6': 2, '7': 2,
  'PG-13': 3, 'TV-14': 3, '14A': 3, '14+': 3, '12': 3, '12A': 3, '13+': 3, '13': 3, '14': 3,
  R: 4, 'NC-17': 4, 'TV-MA': 4, '18A': 4, '18+': 4, '18': 4, '15': 4, '16': 4, A: 4, X: 4, XXX: 4, R18: 4,
}
/** 1–4 for a rating label, or undefined when it's missing or not a real rating ("NR", "Unrated") */
function ratingLevel (cert: string | undefined | null): number | undefined {
  if (!cert) return undefined
  const c = cert.trim().toUpperCase().replace(/^[A-Z]{2}\//, '').replace(/\s+/g, '')
  return LEVELS[c] ?? LEVELS[c.replace(/^TV/, 'TV-')]
}

const UNLOCK_MS = 60 * 60_000

export class Parental {
  /** sign-in → unlocked until */
  private unlocked = new Map<string, number>()
  private levelCache: { v: string, map: Map<string, number> } | null = null

  constructor (private app: App, private joins: Joins) {}
  private get db () { return this.app.db }

  // ---------------------------------------------------------------- PIN

  get pinSet () { return !!this.db.kvGet<PinRecord>('parental:pin') }

  /** (not at once: everything that plays would stand still for it) */
  private async hash (pin: string, salt: string) { return (await scryptAsync(pin, salt, 32)).toString('base64') }

  /**
   * Checks a PIN, with a short lock-out after several wrong tries (a 4-digit PIN is easy to guess otherwise).
   * `who`: whose tries are counted together (http/tries.ts). Not a sign-in, nor an address that somebody signed in
   * asks from: having another of those would be five more tries.
   */
  async verify (pin: unknown, who: string): Promise<boolean> {
    const rec = this.db.kvGet<PinRecord>('parental:pin')
    if (!rec) return true
    if (pin && typeof pin !== 'string') throw new HttpError(400, 'The PIN must be 4 to 8 digits.')
    const right = this.app.tries.beginPin(who)
    if (!right) throw new HttpError(429, 'Too many wrong PINs. Wait a few minutes and try again.', 'pin_wait')
    if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) return false
    const ok = timingSafeEqual(Buffer.from(await this.hash(pin, rec.salt)), Buffer.from(rec.hash))
    if (ok) right()
    return ok
  }

  /** Sets, changes or (with an empty new PIN) removes the PIN; changing or removing needs the current one */
  async setPin (next: string | null, current: string | undefined, who: string) {
    if (next && !(typeof next === 'string' && /^\d{4,8}$/.test(next))) {
      throw new HttpError(400, 'The PIN must be 4 to 8 digits.')
    }
    if (this.pinSet && !await this.verify(current, who)) {
      throw new HttpError(403, 'The current PIN is wrong.', 'bad_pin')
    }
    if (!next) {
      this.db.run("DELETE FROM kv WHERE key IN ('parental:pin', 'parental:locks')")
      this.unlocked.clear()
    } else {
      const salt = randomBytes(16).toString('base64')
      this.db.kvSet('parental:pin', { salt, hash: await this.hash(next, salt) })
    }
    this.app.changed(['parental', 'channels', 'groups', 'movies', 'series'])
  }

  /**
   * A right PIN unlocks locked channels and categories for this sign-in for an hour. Streams that
   * an external player opens with the profile's stream link (no sign-in of their own) go by the profile.
   * `tries`: whose wrong PINs are counted together (see `verify`).
   */
  async unlock (pin: string, who: string, userId: string, tries: string) {
    if (!this.pinSet) return { until: 0 }
    if (!await this.verify(pin, tries)) throw new HttpError(403, 'Wrong PIN.', 'bad_pin')
    const until = Date.now() + UNLOCK_MS
    this.unlocked.set(who, until)
    this.unlocked.set(`user:${userId}`, until)
    return { until }
  }

  lockAgain (who: string, userId: string) { this.unlocked.delete(who); this.unlocked.delete(`user:${userId}`) }
  isUnlocked (who: string) { const u = this.unlocked.get(who); return !!u && u > Date.now() }

  // ---------------------------------------------------------------- locks

  locks (): Locks { return { channels: [], groups: [], ...(this.db.kvGet<Locks>('parental:locks') ?? {}) } }

  setLock (kind: 'channel' | 'group', id: string, on: boolean) {
    if (!this.pinSet) throw new HttpError(400, 'Set a parental PIN first (Settings → Parental controls).', 'no_pin')
    const l = this.locks()
    const list = kind === 'channel' ? l.channels : l.groups
    if (on && !list.includes(id)) list.push(id)
    if (!on) {
      // (the lock may be on another version of the channel: it holds for all of them)
      const key = kind === 'channel' ? this.versionOf(id) : undefined
      const stays = list.filter((x) => x !== id && !(key && this.versionOf(x) === key))
      if (kind === 'channel') l.channels = stays; else l.groups = stays
    }
    this.db.kvSet('parental:locks', l)
    this.app.changed(['parental', 'channels', 'groups', 'movies', 'series'])
  }

  /** A library, all of which is one group, was given another name: a lock on it holds under that one */
  renamed (sourceId: string, kind: 'movie' | 'series', name: string) {
    const l = this.locks()
    const of = `${sourceId}:${kind}:`
    const groups = [...new Set(l.groups.map((key) => (key.startsWith(of) ? of + name : key)))]
    if (groups.join('\n') === l.groups.join('\n')) return
    this.db.kvSet('parental:locks', { ...l, groups })
    this.app.changed(['parental'])
  }

  /** What a channel has in common with its other versions (HD, SD, a backup) */
  private versionOf (id: string): string | undefined {
    const c = this.db.get<{ source_id: string, name: string }>('SELECT source_id, name FROM channels WHERE id = ?', id)
    return c && this.joins.key({ id, sourceId: c.source_id, name: c.name })
  }

  /** The locks as they are looked up, for every item of a list: worked out once, until a lock or a channel changes */
  private sets () {
    const v = this.app.v('parental', 'channels', 'joins')
    if (this.setsCache?.v === v) return this.setsCache.sets
    const l = this.pinSet ? this.locks() : { channels: [], groups: [] }
    const sets = {
      channels: new Set(l.channels),
      versions: new Set(l.channels.map((id) => this.versionOf(id)).filter(Boolean)),
      groups: new Set(l.groups),
    }
    this.setsCache = { v, sets }
    return sets
  }
  private setsCache?: { v: string, sets: Record<'channels' | 'versions' | 'groups', Set<string | undefined>> }

  /** A lock on a channel holds for every version of it. Group ids are `${sourceId}:${kind}:${name}`. */
  channelLocked (c: Pick<Channel, 'id' | 'sourceId' | 'group' | 'name'>, s = this.sets()) {
    return s.channels.has(c.id) || (s.versions.size > 0 && s.versions.has(this.joins.key(c)))
      || s.groups.has(`${c.sourceId}:live:${c.group}`)
  }
  vodLocked (kind: 'movie' | 'series', x: Pick<Movie, 'sourceId' | 'group'>, s = this.sets()) {
    return s.groups.has(`${x.sourceId}:${kind}:${x.group}`)
  }
  groupLocked (key: string, s = this.sets()) { return s.groups.has(key) }

  /** Marks locked items (lists keep them, with a lock); the copies don't touch cached lists */
  mark<T extends { locked?: boolean }> (list: T[], locked: (x: T, s: ReturnType<Parental['sets']>) => boolean): T[] {
    if (!this.pinSet) return list
    const s = this.sets()
    return list.map((x) => (locked(x, s) ? { ...x, locked: true } : x))
  }
  /** What the marks on a list go by: another when a lock was set or lifted (for whoever keeps a marked list) */
  get marksKey () { return this.pinSet ? this.app.v('parental', 'channels', 'joins') : '' }
  markChannels (list: Channel[]) { return this.mark(list, (c, s) => this.channelLocked(c, s)) }
  markVod<T extends Movie | Series> (kind: 'movie' | 'series', list: T[]) {
    return this.mark(list, (x, s) => this.vodLocked(kind, x, s))
  }

  /** Before playing: a locked channel or category needs this sign-in to be unlocked */
  requireUnlocked (locked: boolean, who: string, what: string) {
    if (locked && this.pinSet && !this.isUnlocked(who)) {
      throw new HttpError(423, `${what} is locked. Enter the parental PIN to watch.`, 'locked')
    }
  }

  // ---------------------------------------------------------------- kids profiles

  /** Rating levels of everything that has one (movies and shows; episodes go by their show) */
  levels (): Map<string, number> {
    const v = this.app.v('art')
    if (this.levelCache?.v === v) return this.levelCache.map
    const map = new Map<string, number>()
    for (const r of this.db.all<{ id: string, cert: string | null }>(
      `SELECT id, json_extract(data, '$.cert') AS cert FROM art WHERE json_extract(data, '$.cert') IS NOT NULL`
    )) {
      const l = ratingLevel(r.cert)
      if (l) map.set(r.id, l)
    }
    this.levelCache = { v, map }
    return map
  }

  /** Can a kids profile with this limit see it? Adult categories never; unrated only if allowed. */
  allowedForKids (
    x: { id: string, group?: string },
    max: number | undefined,
    unrated: boolean,
    levels = this.levels()
  ) {
    if (ADULT.test(x.group ?? '')) return false
    if (!max) return true
    const l = levels.get(x.id)
    return l === undefined ? unrated : l <= max
  }
}


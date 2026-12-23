// Channels somebody joined by hand: the same channel under names that don't show it ("TSN 1" and "TSN One"), or
// from two providers. From then on they are versions of one channel, wherever versions count: in the lists, for
// the archive of another version, and for a lock. And the other way round: a version somebody took out of the
// channel its name puts it in, which is a channel of its own from then on.

import { randomUUID } from 'node:crypto'
import type { Channel } from '@broadcastr/core/types'
import { versionKey } from '@broadcastr/core/lib/variants'
import type { App } from '../app'
import { HttpError } from '../http/router'

type Named = Pick<Channel, 'id' | 'sourceId' | 'name'>
/** What is stored for a version that was taken out of its channel: a key nothing else has */
const ALONE = 'alone|'
interface Stored { channel_id: string, key: string, source_id: string, name: string }

export class Joins {
  constructor (private app: App) {}
  private get db () { return this.app.db }

  private cache?: { v: string, byId: Map<string, string>, byName: Map<string, string>, members?: Map<string, string[]> }

  /** (only those whose channel is still there) */
  private stored () {
    return this.db.all<Stored>(
      'SELECT j.channel_id, j.key, c.source_id, c.name FROM chan_joins j JOIN channels c ON c.id = j.channel_id'
    )
  }

  /**
   * The joins as they are looked up. One is kept by channel, so it outlives a new name. The names they have now
   * come along, so that a version the provider adds later (a 4K one, say) belongs to it as well.
   */
  private read () {
    const v = this.app.v('channels', 'joins')
    if (this.cache?.v === v) return this.cache
    const byId = new Map<string, string>()
    const byName = new Map<string, string>()
    for (const r of this.stored()) {
      byId.set(r.channel_id, r.key)
      // (one that was taken out stays by itself: nothing joins it by having its name)
      if (!r.key.startsWith(ALONE)) byName.set(versionKey({ sourceId: r.source_id, name: r.name }), r.key)
    }
    return (this.cache = { v, byId, byName })
  }

  /** Most servers have none, and then nothing is looked up */
  get any () { return this.read().byId.size > 0 }

  /** What somebody said of a channel, if anything: the join it is in, or that it is by itself */
  private said (c: Named): string | undefined {
    const j = this.read()
    return j.byId.size ? j.byId.get(c.id) ?? j.byName.get(versionKey(c)) : undefined
  }

  /** The join a channel is in, if any */
  joined (c: Named): string | undefined {
    const key = this.said(c)
    return key?.startsWith(ALONE) ? undefined : key
  }

  /** Somebody took it out of the channel its name puts it in */
  alone (c: Named): boolean { return !!this.said(c)?.startsWith(ALONE) }

  /** What a channel has in common with its other versions: its name without the quality, or what it was joined to */
  key = (c: Named): string => this.said(c) ?? versionKey(c)

  /** Every channel of each join, wherever it is listed */
  private members () {
    const j = this.read()
    if (j.members) return j.members
    const members = new Map<string, string[]>()
    for (const r of this.db.stmt('SELECT id, source_id, name FROM channels').iterate() as Iterable<{
      id: string, source_id: string, name: string
    }>) {
      const key = j.byId.get(r.id) ?? j.byName.get(versionKey({ sourceId: r.source_id, name: r.name }))
      if (key) members.set(key, [...(members.get(key) ?? []), r.id])
    }
    return (j.members = members)
  }

  /** The channels joined to these that aren't among them: those in another group, or from another provider */
  others (list: Named[]): string[] {
    if (!this.any) return []
    const have = new Set(list.map((c) => c.id))
    const keys = new Set(list.map((c) => this.joined(c)).filter((k): k is string => !!k))
    return [...keys].flatMap((k) => this.members().get(k) ?? []).filter((id) => !have.has(id))
  }

  private named (ids: string[]): Named[] {
    if (!ids.length) return []
    return this.db.all<{ id: string, source_id: string, name: string }>(
      `SELECT id, source_id, name FROM channels WHERE id IN (${ids.map(() => '?').join(',')})`,
      ...ids
    ).map((r) => ({ id: r.id, sourceId: r.source_id, name: r.name }))
  }

  /** These channels are one from now on. A join any of them was in already comes along. */
  join (channelIds: string[]) {
    const channels = this.named(channelIds)
    if (new Set(channels.map(this.key)).size < 2) {
      throw new HttpError(400, 'Pick two or more channels that aren’t one already.')
    }
    const had = [...new Set(channels.map((c) => this.joined(c)).filter((k): k is string => !!k))]
    // (never one made from a channel: that one may have left this join since, and begin another)
    const key = had[0] ?? 'join|' + randomUUID()
    this.db.tx(() => {
      for (const other of had.slice(1)) this.db.run('UPDATE chan_joins SET key = ? WHERE key = ?', key, other)
      for (const c of channels) {
        this.db.run('INSERT OR REPLACE INTO chan_joins (channel_id, key) VALUES (?, ?)', c.id, key)
      }
      // (a version put back with the others of its name: that is how it was before anybody said anything)
      this.settle([key])
    })
    this.app.changed(['joins', 'channels'])
  }

  /** What is left of a join may be one channel and its versions, which need nobody's word to be one */
  private settle (keys: Iterable<string>) {
    const left = new Map<string, Set<string>>()
    for (const r of this.stored()) {
      left.set(r.key, (left.get(r.key) ?? new Set()).add(versionKey({ sourceId: r.source_id, name: r.name })))
    }
    for (const key of new Set(keys)) {
      if ((left.get(key)?.size ?? 0) < 2) this.db.run('DELETE FROM chan_joins WHERE key = ?', key)
    }
  }

  /** This one version is a channel of its own from now on, whatever its name has in common with others */
  takeOut (channelId: string) {
    const [c] = this.named([channelId])
    if (!c) throw new HttpError(404, 'That channel is no longer there.')
    const was = this.joined(c)
    this.db.tx(() => {
      this.db.run('INSERT OR REPLACE INTO chan_joins (channel_id, key) VALUES (?, ?)', c.id, ALONE + c.id)
      if (was) this.settle([was])
    })
    this.app.changed(['joins', 'channels'])
  }

  /** These channels are by themselves again, with the versions their names give them */
  apart (channelIds: string[]) {
    // (with every version of theirs: one that was hidden or filtered out when they were sent is joined too)
    const names = new Set(this.named(channelIds).map(versionKey))
    const out = this.stored().filter((r) => names.has(versionKey({ sourceId: r.source_id, name: r.name })))
    this.db.tx(() => {
      for (const r of out) this.db.run('DELETE FROM chan_joins WHERE channel_id = ?', r.channel_id)
      this.settle(out.map((r) => r.key))
    })
    this.app.changed(['joins', 'channels'])
  }

  /** None are joined by hand any more, and none kept apart */
  clear () {
    this.db.run('DELETE FROM chan_joins')
    this.app.changed(['joins', 'channels'])
  }
}

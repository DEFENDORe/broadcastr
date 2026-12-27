// The server's lineup, as an admin set it up in the IPTV Manager: which channels are hidden, which stream of a
// channel plays first, the order of the groups and of the channels in one, and which of a provider's groups are
// left out. One for everybody, and what other apps are given: only Favourites (and their order) are a profile's.
// The groups an admin made are in myGroups.ts; names, pictures, merges and guides in looks.ts, joins.ts, queries.ts.

import type { App } from '../app'

export class Lineup {
  constructor (private app: App) {}
  private get db () { return this.app.db }

  private cache?: { v: string, hidden: Set<string>, first: Set<string>, archive: Set<string>, groups: Set<string> }
  private read () {
    const v = this.app.v('chanPrefs', 'groups')
    if (this.cache?.v === v) return this.cache
    const rows = this.db.all<{
      channel_id: string, hidden: number | null, first: number | null, archive: number | null
    }>('SELECT channel_id, hidden, first, archive FROM guide_channels')
    return (this.cache = {
      v,
      hidden: new Set(rows.filter((r) => r.hidden).map((r) => r.channel_id)),
      first: new Set(rows.filter((r) => r.first).map((r) => r.channel_id)),
      archive: new Set(rows.filter((r) => r.archive).map((r) => r.channel_id)),
      groups: new Set(this.db.all<{ group_id: string }>('SELECT group_id FROM guide_hidden_groups')
        .map((r) => r.group_id)),
    })
  }

  /** Channels left out of every list */
  get hidden (): ReadonlySet<string> { return this.read().hidden }
  /** The versions chosen to play first, each among the versions of its channel */
  get first (): ReadonlySet<string> { return this.read().first }
  /** The versions chosen to play what was shown from (catch-up), each among those of its channel that keep it */
  get archive (): ReadonlySet<string> { return this.read().archive }
  /** A provider's groups that are left out, by their ids */
  get hiddenGroups (): ReadonlySet<string> { return this.read().groups }

  channels () {
    return this.db.all<{ channel_id: string, hidden: number | null, first: number | null }>(
      'SELECT channel_id, hidden, first FROM guide_channels'
    ).map((r) => ({ id: r.channel_id, hidden: !!r.hidden || undefined, first: !!r.first || undefined }))
      .filter((r) => r.hidden || r.first)
  }

  /**
   * A channel, given as all its versions (HD, FHD …): hidden or shown together, as they are one row wherever
   * they are listed, and which of them plays first (null: the one the settings would pick).
   */
  setChannels (ids: string[], patch: { hidden?: boolean, first?: string | null, archive?: string | null }) {
    this.db.tx(() => {
      for (const id of ids) {
        const cur = this.db.get<{ hidden: number | null, first: number | null, archive: number | null }>(
          'SELECT hidden, first, archive FROM guide_channels WHERE channel_id = ?', id
        )
        const hidden = 'hidden' in patch ? (patch.hidden ? 1 : null) : cur?.hidden ?? null
        const first = 'first' in patch ? (id === patch.first ? 1 : null) : cur?.first ?? null
        const archive = 'archive' in patch ? (id === patch.archive ? 1 : null) : cur?.archive ?? null
        if (!hidden && !first && !archive) this.db.run('DELETE FROM guide_channels WHERE channel_id = ?', id)
        else {
          this.db.run(
            'INSERT OR REPLACE INTO guide_channels (channel_id, hidden, first, archive) VALUES (?, ?, ?, ?)',
            id, hidden, first, archive
          )
        }
      }
    })
    this.app.changed(['chanPrefs', 'channels'])
  }

  /** The order a list was put in: item → place */
  order (list: string) {
    return new Map(this.db.all<{ item_id: string, sort: number }>(
      'SELECT item_id, sort FROM guide_order WHERE list = ?', list
    ).map((r) => [r.item_id, r.sort]))
  }

  /**
   * The order of a list: the channels of a group (the list is its key), or the groups themselves ('groups:live',
   * 'groups:movie', 'groups:series'). None: the provider's order again.
   */
  setOrder (list: string, ids: string[]) {
    this.db.tx(() => {
      this.db.run('DELETE FROM guide_order WHERE list = ?', list)
      ids.forEach((id, k) => this.db.run(
        'INSERT OR REPLACE INTO guide_order (list, item_id, sort) VALUES (?, ?, ?)', list, id, k
      ))
    })
    // (lists that span groups are laid out by the order of the groups, and are kept under `chanPrefs`)
    this.app.changed(list.startsWith('groups:') ? ['groups', 'chanPrefs'] : ['chanPrefs', 'channels'])
  }

  /** Which lists have an order of an admin's */
  ordered (): string[] {
    return this.db.all<{ list: string }>('SELECT DISTINCT list FROM guide_order').map((r) => r.list)
  }

  /** A provider's group left out of the lineup, or back in it */
  hideGroups (groupIds: string[], hidden: boolean) {
    this.db.tx(() => {
      for (const id of groupIds) {
        if (hidden) this.db.run('INSERT OR IGNORE INTO guide_hidden_groups (group_id) VALUES (?)', id)
        else this.db.run('DELETE FROM guide_hidden_groups WHERE group_id = ?', id)
      }
    })
    this.app.changed(['groups', 'channels', 'movies', 'series'])
  }

  reset (what: 'hidden' | 'order' | 'version' | 'groups') {
    if (what === 'hidden') this.db.run('UPDATE guide_channels SET hidden = NULL')
    else if (what === 'version') this.db.run('UPDATE guide_channels SET first = NULL, archive = NULL')
    else if (what === 'order') this.db.run('DELETE FROM guide_order')
    else this.db.run('DELETE FROM guide_hidden_groups')
    this.db.run('DELETE FROM guide_channels WHERE hidden IS NULL AND first IS NULL AND archive IS NULL')
    this.app.changed(['chanPrefs', 'channels', 'groups', 'movies', 'series'])
  }
}

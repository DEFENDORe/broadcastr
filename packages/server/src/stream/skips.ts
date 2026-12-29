// Which parts of something can be skipped (see core/src/lib/skips.ts). Asked for when it starts to
// play, so nothing is looked at beforehand and playing never waits for it. Where the answer comes from,
// the surest first:
//   1. the Plex, Jellyfin or Emby server it is on
//   2. such a server that has the same episode, the same length to the second (your own folders, or
//      a provider's copy): the same cut, so its times fit
//   3. the chapters in the file, if it is your own (a provider's would take a connection)

import { chapterSkips, tidySkips, type Skip } from '@broadcastr/core/lib/skips'
import type { App } from '../app'
import type { MediaServers } from '../library/servers'
import type { VodItem } from './vodItem'
import { fileChapters } from './probe'

/** A media server may still be working it out: asked again after this long (ms) */
const KEEP = 3600_000
const MOST = 500
/** Two copies whose lengths differ by more than this are not taken for the same cut (s) */
const SAME = 1

const plain = (name: string) => name.toLowerCase().replace(/\(\d{4}\)|\[[^\]]*\]/g, '').replace(/[^\p{L}\p{N}]+/gu, '')

export class Skips {
  private found = new Map<string, { at: number, skips: Promise<Skip[]> }>()

  constructor (private app: App, private servers: MediaServers) {}

  get (it: VodItem, duration: number | undefined, own: boolean): Promise<Skip[]> {
    const had = this.found.get(it.id)
    if (had && Date.now() - had.at < KEEP) return had.skips
    const skips = this.look(it, duration, own)
    this.found.set(it.id, { at: Date.now(), skips })
    if (this.found.size > MOST) this.found.delete(this.found.keys().next().value!)
    // (a server that didn't answer is asked the next time)
    skips.catch(() => this.found.delete(it.id))
    return skips
  }

  private async look (it: VodItem, duration: number | undefined, own: boolean): Promise<Skip[]> {
    const twin = it.sourceId.startsWith('srv:') ? it.id : this.twin(it, duration)
    let trouble: unknown
    if (twin) {
      try {
        const skips = tidySkips(await this.servers.skips(twin, duration), duration)
        if (skips.length) return skips
      } catch (e) { trouble = e }
    }
    const chapters = own ? await fileChapters(it.input).catch(() => []) : []
    const skips = tidySkips(chapterSkips(chapters, it.kind === 'episode'), duration)
    if (!skips.length && trouble) throw trouble
    return skips
  }

  /** The same episode on a media server: the same show by name, and the same length */
  private twin (it: VodItem, duration: number | undefined): string | undefined {
    if (it.kind !== 'episode' || !duration) return undefined
    const db = this.app.db
    const me = db.get<{ name: string, season: number, episode: number }>(
      'SELECT s.name, e.season, e.episode FROM episodes e JOIN series s ON s.id = e.series_key WHERE e.id = ?',
      it.id
    )
    if (!me || !plain(me.name)) return undefined
    for (const { id, enabled } of this.servers.list()) {
      if (!enabled) continue
      for (const s of db.all<{ id: string, name: string }>(
        'SELECT id, name FROM series WHERE source_id = ?',
        'srv:' + id
      )) {
        if (plain(s.name) !== plain(me.name)) continue
        const same = db.all<{ id: string, duration: number | null }>(
          'SELECT id, duration FROM episodes WHERE series_key = ? AND season = ? AND episode = ?',
          s.id, me.season, me.episode
        )
          .find((e) => e.duration && Math.abs(e.duration - duration) <= SAME)
        if (same) return same.id
      }
    }
    return undefined
  }
}

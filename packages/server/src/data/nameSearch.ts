// Searching channels, movies and series by name. What makes it forgiving is in core/src/lib/searchWords.ts; the guide
// is searched by programmes.ts.

import type { Channel, Movie, Series } from '@broadcastr/core/types'
import { ADULT } from '@broadcastr/core/lib/contentFilter'
import { fold, hasWords, meant, rank } from '@broadcastr/core/lib/searchWords'
import { setPreferredLang } from '@broadcastr/core/lib/vodVersions'
import type { App } from '../app'
import { groupIdOf, type Lineup } from './lineup'
import type { Queries } from './queries'
import { paced, rowsOf } from './steps'
import type { Viewer } from './viewer'
import { channelsByIds, shownName } from '../db/rows'

/** A search of more words than this isn't put right: it is a sentence, and each word costs a look at every word */
const MOST_WORDS = 6

export class NameSearch {
  constructor (private app: App, private queries: Queries, private lineup: Lineup) {}
  private get db () { return this.app.db }

  private index = new Map<string, { v: string, rows: [string, string, string][] }>()
  private searchIndex (table: 'channels' | 'movies' | 'series') {
    const v = this.app.v(table)
    const hit = this.index.get(table)
    if (hit && hit.v === v) return hit.rows
    const rows: [string, string, string][] = []
    for (const r of this.db.stmt(
      `SELECT id, name, source_id FROM ${table}`
    ).iterate() as Iterable<{ id: string, name: string, source_id: string }>) {
      rows.push(this.namedRow(table, r))
    }
    this.index.set(table, { v, rows })
    return rows
  }

  private vocabulary: { v: string, words: Map<string, number> } | null = null
  /** Every word the names of channels and titles have, with how many of them have it: what a typo is put right by */
  private wordsThereAre () {
    const v = this.app.v('channels', 'movies', 'series')
    if (this.vocabulary?.v !== v) {
      const words = new Map<string, number>()
      for (const table of ['channels', 'movies', 'series'] as const) {
        for (const [, name] of this.searchIndex(table)) {
          for (const w of name.split(' ')) if (w.length > 2) words.set(w, (words.get(w) ?? 0) + 1)
        }
      }
      this.vocabulary = { v, words }
    }
    return this.vocabulary.words
  }

  /** The names of everything, made ready for a search a little at a time */
  private namesReady = new Map<string, Promise<void>>()
  async first () {
    for (const table of ['channels', 'movies', 'series'] as const) {
      const v = this.app.v(table)
      if (this.index.get(table)?.v === v) continue
      const key = table + v
      let run = this.namesReady.get(key)
      if (!run) {
        run = paced(this.readNames(table, v)).finally(() => this.namesReady.delete(key))
        this.namesReady.set(key, run)
      }
      await run
    }
  }
  private * readNames (table: 'channels' | 'movies' | 'series', v: string): Generator<undefined, void> {
    const rows: [string, string, string][] = []
    yield * rowsOf(this.db, table, 'id, name, source_id', (r) => rows.push(this.namedRow(table, r as never)))
    this.index.set(table, { v, rows })
  }
  private namedRow (table: string, r: { id: string, name: string, source_id: string }): [string, string, string] {
    // (a channel is found by what an admin called it as well)
    const named = table === 'channels' ? shownName({ id: r.id, sourceId: r.source_id, name: r.name }) : r.name
    return [r.id, fold(named !== r.name ? named + ' ' + r.name : r.name), r.source_id]
  }

  /**
   * Channels, movies and series by name: forgiving of how a number, an accent or an apostrophe was written, the
   * best answer first. When there is nothing at all, a word that is in no name is put right by the nearest that
   * is, and `meant` says what was searched for in its place (core/src/lib/searchWords.ts).
   */
  search (viewer: Viewer, q: string, limit = 60): {
    channels: Channel[], movies: Movie[], series: Series[], meant?: string
  } {
    const found = this.searchFor(viewer, q, limit)
    if (found.channels.length || found.movies.length || found.series.length) return found
    const words = fold(q).split(' ').filter(Boolean)
    const vocabulary = this.wordsThereAre()
    // (in any name, one way or another: also as two words of it that were typed as one)
    const known = (w: string) => (['movies', 'series', 'channels'] as const).some((table) =>
      this.searchIndex(table).some(([, name]) => hasWords(name, [w])))
    const right = words.length <= MOST_WORDS ? meant(words, known, vocabulary) : undefined
    if (!right) return found
    const again = this.searchFor(viewer, right.join(' '), limit)
    const any = again.channels.length || again.movies.length || again.series.length
    return any ? { ...again, meant: right.join(' ') } : found
  }

  private searchFor (viewer: Viewer, q: string, limit: number) {
    const s = fold(q)
    if (s.length < 2) return { channels: [], movies: [], series: [] }
    const ids = new Set(this.queries.catalog.enabledIds())
    const words = s.split(' ')
    const hidden = viewer.prefs.showHidden ? new Set<string>() : this.lineup.hidden
    // (what somebody may not see is left out before it is cut to so many, or nothing at all might be left)
    const find = <T>(table: 'channels' | 'movies' | 'series', load: (id: string) => T | undefined, ok: (x: T) =>
    boolean) => {
      // The names first, which costs little, and the best of them before the rest; then as many as are wanted
      // of those somebody may see
      const named: { id: string, at: number }[] = []
      for (const [id, name, sid] of this.searchIndex(table)) {
        if (ids.has(sid) && !hidden.has(id) && hasWords(name, words)) named.push({ id, at: rank(name, s, words) })
      }
      named.sort((a, b) => a.at - b.at)
      const hits: T[] = []
      for (const { id } of named) {
        const x = load(id)
        if (!x || !ok(x)) continue
        hits.push(x)
        if (hits.length >= limit) break
      }
      return hits
    }
    const p = viewer.prefs
    setPreferredLang(p.lang || 'en')
    // the same rules as the lists: kids profiles and "hide adult" leave out adult categories, and kids
    // profiles anything rated above their limit; locked things show with a lock
    const hideAdult = p.hideAdult || viewer.kids
    const levels = viewer.kids ? this.queries.parental.levels() : undefined
    const out = this.lineup.hiddenGroups
    const may = (kind: 'movie' | 'series') => (x: Movie | Series) =>
      !(hideAdult && ADULT.test(x.group)) && !out.has(groupIdOf(kind, x)) && this.queries.kidsOk(viewer, x, levels)
    const movies = find('movies', (id) => this.queries.movie(id), may('movie'))
    const series = find('series', (id) => this.queries.series(id), may('series'))
    const channels = this.queries.guides.withGuide(find('channels', (id) => channelsByIds(this.db, [id])[0], (c) =>
      !(hideAdult && ADULT.test(c.group)) && !out.has(groupIdOf('live', c))))
    return {
      channels: this.queries.parental.markChannels(this.queries.versions.offerArchive(channels)),
      movies: this.queries.parental.markVod('movie', this.queries.copies.asTitles(viewer, 'movie', movies)),
      series: this.queries.parental.markVod('series', this.queries.copies.asTitles(viewer, 'series', series)),
    }
  }
}

// Your own movies and TV shows (like Jellyfin / Plex). Each library is a set of folders; scanning
// reads file names, .nfo files and local artwork, and ffprobes new files. Items show up in Movies
// and Series next to your IPTV content, under a virtual source per library.

import { readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import type { Library, MediaProbe, Movie, Series, Episode, Source } from '@broadcastr/core/types'
import type { Art } from '@broadcastr/core/lib/artInfo'
import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { hash, uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Catalog } from '../data/catalog'
import { tmdbOn } from '../data/tmdbKey'
import { HttpError } from '../http/router'
import { probe } from '../stream/probe'
import {
  movieParams, seriesParams, episodeParams, toEpisode, toMovie, MOVIE_COLS, SERIES_COLS, EPISODE_COLS,
} from '../db/rows'
import { carryOver, renumbered, showIdOf, type Move } from './carry'
import { isUnder, look, statsOf, unfinished, withoutPieces, type KnownFile } from './look'
import { FolderWatch } from './watch'
import {
  IMAGE_EXT, READ_BY, discOf, idHints, movieNameOf, parseEpisodeName, parseMovieName, readNfo, seasonOf, showOf,
} from './names'

const ph = (cols: string) => cols.split(',').map(() => '?').join(', ')

/** After a change: wait until nothing has happened for this long… (ms) */
const QUIET = 3000
/** …but no longer than this, for a folder in which something is always going on */
const PATIENCE = 60_000
/** One that was still being copied is looked at again after this */
const AGAIN = 20_000
/** How often watched folders are looked through anyway: network drives rarely say that something changed */
const LOOK_EVERY = 15 * 60_000
/** Files looked into at a time: on a disk most of it is waiting for ffprobe to start */
const PROBES = Math.min(4, Math.max(1, availableParallelism() >> 1))

interface Watched {
  watch: FolderWatch
  /** posters and .nfo files that came or changed since the last scan */
  touched: Set<string>
  timer?: ReturnType<typeof setTimeout>
  since?: number
}

/** A poster or .nfo: says something about the videos beside it */
const isBeside = (path: string) => ['nfo', ...IMAGE_EXT].includes(extname(path).slice(1).toLowerCase())
/** What is in each folder, in small letters → as it is written */
type Listings = Map<string, Promise<Map<string, string>>>

const showId = (sourceId: string, key: string) => `${sourceId}:s:${hash(key.toLowerCase())}`

export class MediaLibrary {
  /** Scan progress per library */
  readonly scanning = new Map<string, { phase: string, done: number, total: number }>()
  private timer: ReturnType<typeof setInterval>

  constructor (private app: App, catalog: Catalog) {
    catalog.virtual = () => [...this.virtualSources(), ...this.extraVirtual()]
    app.reads(() => this.importsState())
    this.timer = setInterval(() => this.scanStale(), 30 * 60_000)
    this.timer.unref?.()
    // (after a moment: what was added while the server was off, and starts the watching)
    for (const l of this.list()) this.rewatch(l.id, 10_000)
    this.looking = setInterval(() => { for (const id of this.watched.keys()) this.soon(id, 0) }, LOOK_EVERY)
    this.looking.unref?.()
  }

  // ---------------------------------------------------------------- watching the folders

  private watched = new Map<string, Watched>()
  private looking: ReturnType<typeof setInterval>

  /** Is it told of changes as they happen? */
  isWatching (id: string) { return !!this.watched.get(id)?.watch.working }

  /** Starts or stops watching a library's folders, as it is set now */
  private rewatch (id: string, wait = QUIET) {
    this.unwatch(id)
    const lib = this.get(id)
    if (!lib?.enabled || lib.watch === false) return
    const w: Watched = {
      touched: new Set(),
      watch: new FolderWatch(lib.paths,
        (path) => { if (isBeside(path)) w.touched.add(path); this.soon(id) },
        (message) => this.app.log('warn', `library ${lib.name}: ${message}`)),
    }
    this.watched.set(id, w)
    // (the watching itself starts with a look through the folders)
    this.soon(id, wait)
  }

  private unwatch (id: string) {
    const w = this.watched.get(id)
    if (!w) return
    clearTimeout(w.timer)
    w.watch.close()
    this.watched.delete(id)
  }

  /** Every library is gone through as a whole now and then, also for metadata that couldn't be fetched before */
  private scanStale () {
    for (const l of this.list()) {
      if (!l.enabled || (l.lastScan && Date.now() - l.lastScan < 6 * 3600_000)) continue
      void this.scan(l.id, true, true).catch(() => undefined)
    }
  }

  /** Looks through a library once things have been quiet for a moment */
  private soon (id: string, wait = QUIET) {
    const w = this.watched.get(id)
    if (!w) return
    const now = Date.now()
    w.since ??= now
    clearTimeout(w.timer)
    w.timer = setTimeout(() => {
      w.since = undefined
      // (a scan is running: what changed meanwhile may have been behind it already)
      if (this.scanning.has(id)) { this.soon(id); return }
      void this.scan(id, true).catch((e) =>
        this.app.log('warn', `library ${this.get(id)?.name}: ${(e as Error).message}`))
    }, Math.max(0, Math.min(wait, w.since + Math.max(PATIENCE, wait) - now)))
    w.timer.unref?.()
  }

  /** Is something being watched or recorded? Then files are looked into one at a time (set by the server) */
  busy: () => boolean = () => false

  /** Other modules (media servers) add their own virtual source */
  extraVirtual: () => Source[] = () => []

  private get db () { return this.app.db }
  list (): Library[] { return this.db.docs<Library>('libraries').all() }

  /**
   * Where a file of one of the libraries is, from that library's folder on: its match was made from that
   * name, so whoever puts a match right wants to see it. Undefined: no file of a library's.
   */
  placeOf (sourceId: string, path: string | undefined): string | undefined {
    const lib = path && sourceId.startsWith('lib:') ? this.get(sourceId.slice(4)) : undefined
    const root = lib?.paths.find((p) => isUnder(path!, p))
    return root ? relative(root, path!) : undefined
  }
  get (id: string) { return this.db.docs<Library>('libraries').get(id) }

  virtualSources (): Source[] {
    return this.list().map((l) => ({
      id: 'lib:' + l.id,
      name: l.name,
      type: 'library' as const,
      enabled: l.enabled,
      proxy: 'off' as const,
      lastSync: l.lastScan,
      status: l.status,
      counts: { live: 0, movie: l.counts?.movies ?? 0, series: l.counts?.series ?? 0 },
    }))
  }

  save (l: Partial<Library> & { name: string, kind: Library['kind'], paths: string[] }): Library {
    const paths = l.paths.map((p) => p.trim()).filter(Boolean).map((p) => resolve(p))
    if (!paths.length) throw new HttpError(400, 'Add at least one folder.')
    for (const p of paths) if (!existsSync(p)) throw new HttpError(400, `The folder ${p} doesn't exist on the server.`)
    const prev = l.id ? this.get(l.id) : undefined
    const lib: Library = {
      ...prev,
      id: l.id || uid(),
      name: l.name.trim() || 'Library',
      kind: l.kind,
      paths,
      enabled: l.enabled !== false,
      watch: l.watch !== false,
    }
    this.db.tx(() => {
      this.db.run('INSERT OR REPLACE INTO libraries (id, data) VALUES (?, ?)', lib.id, JSON.stringify(lib))
      this.fileUnder(lib)
    })
    this.app.changed(['sources', 'libraries'])
    this.rewatch(lib.id)
    void this.scan(lib.id).catch((e) => this.app.log('warn', 'scan: ' + e))
    return lib
  }

  /** Told of the name a library's titles are listed under: for a lock on it (set by the server) */
  onNamed: (sourceId: string, kind: 'movie' | 'series', name: string) => void = () => undefined

  /**
   * Its titles are a group with the library's name. Given another, they all move to it: a scan leaves out files that
   * haven't changed, so the films of a renamed library stayed in the group it had before, which was gone.
   */
  private fileUnder ({ id, name, kind: of }: Library) {
    const sid = 'lib:' + id
    const [table, kind] = of === 'movies' ? ['movies', 'movie'] as const : ['series', 'series'] as const
    this.db.tx(() => {
      const moved = this.db.run(`UPDATE ${table} SET grp = ? WHERE source_id = ? AND grp IS NOT ?`, name, sid, name)
      this.db.run(
        'UPDATE groups SET id = ?, name = ? WHERE source_id = ? AND kind = ? AND name <> ?',
        `${sid}:${kind}:${name}`, name, sid, kind, name
      )
      this.onNamed(sid, kind, name)
      if (Number(moved.changes)) this.app.changed([table, 'groups'])
    })
  }

  private patch (id: string, patch: Partial<Library>) {
    const cur = this.get(id)
    if (!cur) return
    const next = { ...cur, ...patch }
    this.db.run('UPDATE libraries SET data = ? WHERE id = ?', JSON.stringify(next), id)
    this.app.changed(['sources', 'libraries'])
  }

  remove (id: string) {
    this.unwatch(id)
    this.forget(id)
    this.app.changed(['sources', 'libraries', 'movies', 'series', 'groups', 'episodes'])
  }

  /** Takes a library and everything of it out of the database */
  private forget (id: string) {
    const sid = 'lib:' + id
    this.db.tx(() => {
      this.db.run('DELETE FROM movies WHERE source_id = ?', sid)
      this.db.run('DELETE FROM episodes WHERE series_key IN (SELECT id FROM series WHERE source_id = ?)', sid)
      this.db.run('DELETE FROM series WHERE source_id = ?', sid)
      this.db.run('DELETE FROM groups WHERE source_id = ?', sid)
      this.db.run('DELETE FROM library_files WHERE library_id = ?', id)
      this.db.run('DELETE FROM libraries WHERE id = ?', id)
    })
  }

  /** Folders the admin can pick from (server-side file browser) */
  async browse (path?: string): Promise<{ path: string, parent?: string, dirs: string[] }> {
    const home = process.env.HOME || process.env.USERPROFILE || '/'
    const p = resolve(path || home)
    let entries: string[] = []
    try {
      entries = (await readdir(p, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b))
    } catch (e) {
      throw new HttpError(400, `Can't open ${p}: ${(e as Error).message}`)
    }
    return { path: p, parent: dirname(p) !== p ? dirname(p) : undefined, dirs: entries }
  }

  // ---------------------------------------------------------------- scanning

  /**
   * Called after a scan (the server fetches metadata and artwork for the library). `fresh`: the
   * titles that are new or changed, when only those are worth looking at.
   */
  afterScan: (sourceId: string, fresh?: Set<string>) => void = () => undefined

  /** Libraries that were changed while they were being looked through */
  private anew = new Set<string>()

  /**
   * `auto`: nobody pressed a button. It stays quiet unless something changed, and is careful with
   * what seems gone. `whole`: goes through everything all the same.
   */
  async scan (id: string, auto = false, whole = false) {
    const quiet = auto && !whole
    const lib = this.get(id)
    if (!lib) throw new HttpError(404, 'No such library')
    if (this.scanning.has(id)) {
      // (what somebody asked for meanwhile, such as another folder, is looked through right after)
      if (!auto) this.anew.add(id)
      return
    }
    const sid = 'lib:' + id
    this.fileUnder(lib)
    const progress = (phase: string, done = 0, total = 0) => {
      this.scanning.set(id, { phase, done, total })
      this.app.importsChanged()
    }
    if (quiet) this.scanning.set(id, { phase: 'Looking for files', done: 0, total: 0 })
    else progress('Looking for files')
    const w = this.watched.get(id)
    const touched = w?.touched ?? new Set<string>()
    if (w) w.touched = new Set()
    try {
      const known = new Map(this.db.all<KnownFile>(
        `SELECT path, item_id, size, mtime, COALESCE(n.read_by, 0) AS names
         FROM library_files LEFT JOIN library_names n USING (library_id, path) WHERE library_id = ?`,
        id
      ).map((r) => [r.path, r]))
      const fresh = new Set<string>()
      for (const show of this.readAnew(lib, known)) fresh.add(show)
      const found = await look(lib, known, auto)
      // (something may have landed in a new folder before it was watched)
      const watching = this.isWatching(id)
      const more = w?.watch.sync(found.dirs)
      if (more && watching) this.soon(id)
      if (this.isWatching(id) !== watching) this.app.changed(['libraries'])
      // A new poster.jpg or .nfo is about the film in its folder, one named after a video about that one
      const isTouched = (path: string) => {
        const folder = dirname(path), base = basename(path, extname(path))
        const own = lib.kind === 'movies' && !lib.paths.includes(folder)
        for (const t of touched) if (dirname(t) === folder && (own || basename(t).startsWith(base))) return true
        return false
      }
      const stats = await statsOf(found.files.map((f) => f.path))
      if (lib.kind === 'movies') withoutPieces(found, stats, known)
      const isUnchanged = (path: string) => {
        const prev = known.get(path), st = stats.get(path)
        return !!prev && !!st && prev.size === st.size && prev.mtime === Math.round(st.mtimeMs) && !isTouched(path)
      }
      const changed = found.files.map((f) => f.path).filter((p) => !isUnchanged(p))
      // Its name was read by an earlier version: read again, but what is in the file is known
      const isStale = (path: string) => isUnchanged(path) && known.get(path)!.names !== READ_BY
      const there = new Set(found.files.map((f) => f.path))
      /** It is in the database, and that says where it is (the same film in two folders is one, also when one goes) */
      const isKept = (table: 'movies' | 'episodes', itemId: string) => {
        const at = this.db.get<{ path: string }>(
          `SELECT json_extract(extra, '$.path') AS path FROM ${table} WHERE id = ?`, itemId
        )?.path
        return !!at && there.has(at)
      }
      const missing = [...known.values()].filter((r) => !there.has(r.path))
      const kept = missing.filter((r) => found.lost.some((dir) => isUnder(r.path, dir)))
      // (not watched: nobody would come back for them)
      const growing = w ? await unfinished(changed, stats) : new Set<string>()
      if (growing.size) this.soon(id, AGAIN)
      if (quiet && changed.length === growing.size && missing.length === kept.length && !touched.size
        && !found.files.some((f) => isStale(f.path))) {
        if (lib.status !== found.problem) this.patch(id, { status: found.problem })
        return
      }
      const files = found.files.filter((f) => !growing.has(f.path))
      for (const p of growing) { const r = known.get(p); if (r) kept.push(r) }
      // (listed, but it can't be looked at: removed this moment, or its drive is going. What is known of it stays)
      for (const f of files) { const r = stats.get(f.path) ? undefined : known.get(f.path); if (r) kept.push(r) }
      const seenFiles = new Set<string>()
      const seenItems = { movies: new Set<string>(), series: new Set<string>(), episodes: new Set<string>() }
      let done = 0
      const insMovie = this.db.raw.prepare(`INSERT OR REPLACE INTO movies (${MOVIE_COLS}) VALUES (${ph(MOVIE_COLS)})`)
      const insSeries = this.db.raw.prepare(
        `INSERT OR REPLACE INTO series (${SERIES_COLS}) VALUES (${ph(SERIES_COLS)})`
      )
      const insEp = this.db.raw.prepare(
        `INSERT OR REPLACE INTO episodes (${EPISODE_COLS}) VALUES (${ph(EPISODE_COLS)})`
      )
      const insFile = this.db.raw.prepare(
        'INSERT OR REPLACE INTO library_files (path, library_id, item_id, kind, size, mtime) VALUES (?, ?, ?, ?, ?, ?)'
      )
      const insNames = this.db.raw.prepare('INSERT INTO library_names (library_id, path, read_by) VALUES (?, ?, ?)')
      const seriesDone = new Map<string, Series>()
      const group = lib.name
      /**
       * Removed while it was looked through: nothing more is put in, and what was put in since is taken out again.
       * Its first scan went on to the end, and left films of a library that wasn't there, for good.
       */
      const removed = () => {
        if (this.get(id)) return false
        this.forget(id)
        this.app.changed(['movies', 'series', 'groups', 'episodes'])
        return true
      }
      for (const r of kept) {
        seenFiles.add(r.path)
        if (lib.kind === 'movies') {
          seenItems.movies.add(r.item_id)
          continue
        }
        seenItems.episodes.add(r.item_id)
        seenItems.series.add(showIdOf(r.item_id))
      }

      const lists: Listings = new Map()
      const media = this.prober(files.map((f) => f.path).filter((p) => stats.get(p) && !isUnchanged(p)))
      /** The other videos in a film's folder: with several films in it, it isn't called after one of them */
      const beside = new Map<string, string[]>()
      for (const f of files) {
        const folder = dirname(f.path)
        const l = beside.get(folder)
        if (l) l.push(basename(f.path)); else beside.set(folder, [basename(f.path)])
      }
      const rowOf = (table: string, itemId: string) => this.db.get(`SELECT * FROM ${table} WHERE id = ?`, itemId)

      for (const f of files) {
        if (removed()) return
        done++
        if (done % 10 === 0) progress('Reading files', done, files.length)
        const st = stats.get(f.path)
        if (!st) continue
        seenFiles.add(f.path)
        const rel = relative(f.root, f.path)
        const unchanged = isUnchanged(f.path)
        if (lib.kind === 'movies') {
          const itemId = `${sid}:m:${hash(rel)}`
          seenItems.movies.add(itemId)
          const isKnown = unchanged && isKept('movies', itemId)
          if (isKnown && !isStale(f.path)) continue
          const row = rowOf('movies', itemId)
          const was = row && toMovie(row)
          // (the film on a copied disc is called what the disc's folder is, not "00001")
          const disc = discOf(rel)
          const folder = disc === undefined ? dirname(f.path) : join(f.root, disc)
          const base = disc === undefined ? basename(f.path, extname(f.path)) : basename(folder)
          const parsed = movieNameOf(folder === f.root ? '' : basename(folder), base, beside.get(dirname(f.path)))
          const nfo = await this.nfo([join(folder, base + '.nfo'), join(folder, 'movie.nfo')])
          const probed = isKnown ? was!.media : await media(f.path)
          const art = await this.findImages(lists, folder, base, folder === f.root)
          const hints = idHints(rel)
          const m: Movie & { path: string } = {
            id: itemId,
            sourceId: sid,
            name: nfo?.title || parsed.title,
            group,
            year: nfo?.year || parsed.year,
            poster: art.poster,
            backdrop: art.fanart,
            plot: nfo?.plot,
            rating: nfo?.rating,
            added: Math.round(st.mtimeMs),
            ext: extname(f.path).slice(1).toLowerCase(),
            duration: probed?.duration,
            media: probed,
            path: f.path,
          }
          const isOther = !!was && (was.name !== m.name || was.year !== m.year)
          if (!isKnown || isOther) fresh.add(itemId)
          this.db.tx(() => {
            insMovie.run(...movieParams(m))
            insFile.run(f.path, id, itemId, 'movie', st.size, Math.round(st.mtimeMs))
            insNames.run(id, f.path, READ_BY)
          })
          this.matchAgain(itemId, isOther, nfo?.tmdbId ?? hints.tmdb)
        } else {
          const ep = parseEpisodeName(rel)
          const { key: showKey, name: showName, depth } = showOf(rel, f.root)
          const seriesId = showId(sid, showKey)
          if (!seriesDone.has(seriesId)) {
            const showPath = join(f.root, ...rel.split(sep).slice(0, depth))
            const parsed = parseMovieName(showName)
            const nfo = await this.nfo([join(showPath, 'tvshow.nfo')])
            const art = await this.findImages(lists, showPath, '', true)
            const s: Series & { extra?: Record<string, unknown> } = {
              id: seriesId, sourceId: sid, name: nfo?.title || parsed.title, group, year: nfo?.year || parsed.year,
              poster: art.poster, plot: nfo?.plot, rating: nfo?.rating, added: Math.round(st.mtimeMs),
              extra: art.fanart ? { backdrop: art.fanart } : undefined,
            }
            const existing = this.db.get<{ added: number | null, name: string, year: string | null }>(
              'SELECT added, name, year FROM series WHERE id = ?', seriesId
            )
            if (existing?.added && existing.added > (s.added ?? 0)) s.added = existing.added
            insSeries.run(...seriesParams(s))
            seriesDone.set(seriesId, s)
            seenItems.series.add(seriesId)
            const isOther = !!existing && (existing.name !== s.name || (existing.year ?? undefined) !== s.year)
            const again = this.matchAgain(seriesId, isOther, nfo?.tmdbId ?? idHints(showName).tmdb)
            if (again || isOther) fresh.add(seriesId)
          } else {
            // Newest episode decides "recently added"
            this.db.run(
              'UPDATE series SET added = MAX(COALESCE(added, 0), ?) WHERE id = ?',
              Math.round(st.mtimeMs), seriesId
            )
          }
          const epId = `${seriesId}:${hash(rel)}`
          seenItems.episodes.add(epId)
          const isKnown = unchanged && isKept('episodes', epId)
          if (isKnown && !isStale(f.path)) continue
          const row = rowOf('episodes', epId)
          const was = row && toEpisode(row)
          if (!isKnown) fresh.add(seriesId)
          const base = basename(f.path, extname(f.path))
          const nfo = await this.nfo([join(dirname(f.path), base + '.nfo')])
          const probed = isKnown ? was!.media : await media(f.path)
          const thumb = await this.findImages(lists, dirname(f.path), base)
          const first = nfo?.episode ?? ep?.episode ?? 0
          const sameSeason = nfo?.season === undefined || nfo.season === ep?.season
          const last = sameSeason && ep?.episodeEnd && ep.episodeEnd > first ? ep.episodeEnd : undefined
          const e: Episode & { path: string } = {
            id: epId,
            seriesKey: seriesId,
            season: nfo?.season ?? ep?.season ?? seasonOf(rel) ?? 1,
            episode: first,
            last,
            title: nfo?.title || ep?.title || (ep ? `Episode ${numberOf({ episode: first, last })}` : base),
            plot: nfo?.plot,
            duration: probed?.duration,
            media: probed,
            image: thumb.thumb ?? thumb.poster,
            ext: extname(f.path).slice(1).toLowerCase(),
            airDate: nfo?.aired ?? ep?.date,
            path: f.path,
          }
          this.db.tx(() => {
            insEp.run(...episodeParams(e))
            if (was) renumbered(this.db, seriesId, was, e)
            insFile.run(f.path, id, epId, 'episode', st.size, Math.round(st.mtimeMs))
            insNames.run(id, f.path, READ_BY)
          })
        }
        if (done % 25 === 0) {
          this.app.changed(lib.kind === 'movies' ? ['movies', 'groups'] : ['series', 'episodes', 'groups'])
        }
      }

      if (removed()) return
      progress('Cleaning up', files.length, files.length)
      this.db.tx(() => {
        for (const [p, r] of known) {
          if (seenFiles.has(p)) continue
          this.db.run('DELETE FROM library_files WHERE library_id = ? AND path = ?', id, p)
          // (moved to another of the library's folders, it is the same title still)
          if (lib.kind === 'movies' ? seenItems.movies.has(r.item_id) : seenItems.episodes.has(r.item_id)) continue
          if (lib.kind === 'movies') this.db.run('DELETE FROM movies WHERE id = ?', r.item_id)
          else this.db.run('DELETE FROM episodes WHERE id = ?', r.item_id)
        }
        if (lib.kind === 'tv') {
          for (const r of this.db.all<{ id: string }>('SELECT id FROM series WHERE source_id = ?', sid)) {
            if (!seenItems.series.has(r.id)) {
              this.db.run('DELETE FROM series WHERE id = ?', r.id)
              this.db.run('DELETE FROM episodes WHERE series_key = ?', r.id)
            }
          }
        } else {
          for (const r of this.db.all<{ id: string }>('SELECT id FROM movies WHERE source_id = ?', sid)) {
            if (!seenItems.movies.has(r.id)) this.db.run('DELETE FROM movies WHERE id = ?', r.id)
          }
        }
        const kind = lib.kind === 'movies' ? 'movie' : 'series'
        this.db.run('DELETE FROM groups WHERE source_id = ?', sid)
        const n = lib.kind === 'movies' ? seenItems.movies.size : seenItems.series.size
        if (n) {
          this.db.run(
            'INSERT INTO groups (id, source_id, kind, name, count, sort) VALUES (?, ?, ?, ?, ?, 0)',
            `${sid}:${kind}:${group}`,
            sid,
            kind,
            group,
            n
          )
        }
      })
      this.afterScan(sid, quiet ? fresh : undefined)
      this.patch(id, {
        lastScan: Date.now(),
        status: found.problem,
        counts: lib.kind === 'movies'
          ? { movies: seenItems.movies.size }
          : { series: seenItems.series.size, episodes: seenItems.episodes.size },
      })
      this.app.changed(['movies', 'series', 'episodes', 'groups', 'sources'])
      this.app.log(
        'info',
        `library ${lib.name}: ${files.length} files${quiet ? ` (${fresh.size} title${fresh.size === 1 ? '' : 's'} new or changed)` : ''}`
      )
    } catch (e) {
      this.patch(id, { status: (e as Error).message })
      throw e
    } finally {
      this.scanning.delete(id)
      this.app.importsChanged()
      if (this.anew.delete(id) && this.get(id)) {
        void this.scan(id).catch((e) => this.app.log('warn', 'scan: ' + e))
      }
    }
  }

  importsState () {
    const out: Record<string, unknown> = {}
    for (const [id, s] of this.scanning) {
      out['lib:'
        + id] = {
          sourceId: 'lib:' + id,
          kind: 'content',
          phase: s.phase,
          percent: s.total ? (s.done / s.total) * 100 : undefined,
          detail: s.total ? `${s.done} of ${s.total} files` : undefined,
        }
    }
    return out
  }

  /**
   * Which shows files are of may be read differently than before: what people have of them goes along, before anything
   * is looked at. The shows that got something.
   */
  private readAnew (lib: Library, known: Map<string, KnownFile>): Set<string> {
    const moves: Move[] = []
    if (lib.kind === 'tv') {
      for (const r of known.values()) {
        if (r.names === READ_BY) continue
        const tail = r.item_id.slice(r.item_id.lastIndexOf(':') + 1)
        const root = lib.paths.find((p) => isUnder(r.path, p) && hash(relative(p, r.path)) === tail)
        if (!root) continue
        const { key, name } = showOf(relative(root, r.path), root)
        const to = `${showId('lib:' + lib.id, key)}:${tail}`
        if (to !== r.item_id) moves.push({ path: r.path, from: r.item_id, to, show: parseMovieName(name) })
      }
    }
    if (moves.length) {
      carryOver(this.db, lib.id, moves, !tmdbOn(this.app.settings))
      for (const m of moves) known.get(m.path)!.item_id = m.to
      this.app.onNumbersMoved()
      this.app.changed(['series', 'episodes', 'matches', 'art', 'favorites', 'progress', 'mygroups'])
    }
    return new Set(moves.map((m) => showIdOf(m.to)))
  }

  /** Looks into these files, the next few while one is waited for */
  private prober (paths: string[]) {
    const ahead = new Map<string, Promise<MediaProbe | undefined>>()
    const asked = new Set<string>()
    let at = 0
    return (path: string) => {
      const job = ahead.get(path) ?? this.probe(path)
      ahead.delete(path)
      asked.add(path)
      const most = this.busy() ? 1 : PROBES
      while (ahead.size < most - 1 && at < paths.length) {
        const next = paths[at++]
        if (asked.has(next) || ahead.has(next)) continue
        ahead.set(next, this.probe(next))
      }
      return job
    }
  }

  private async probe (path: string) {
    try {
      return await probe(path, { timeout: 60_000 })
    } catch (e) {
      this.app.log('warn', `probe ${basename(path)}: ${(e as Error).message}`)
      return undefined
    }
  }

  private async nfo (paths: string[]) {
    for (const p of paths) { try { return readNfo(await readFile(p, 'utf8')) } catch { /* next */ } }
    return undefined
  }

  /** poster.jpg / folder.jpg / <name>-poster.jpg, fanart / backdrop, <name>-thumb.jpg */
  private async findImages (lists: Listings, dir: string, base: string, folderLevel = false) {
    // (each folder is listed once in a scan: a thousand films in one had it listed a thousand times)
    let list = lists.get(dir)
    if (!list) {
      list = readdir(dir).then((names) => new Map(names.map((n) => [n.toLowerCase(), n])), () => new Map())
      lists.set(dir, list)
    }
    const lower = await list
    const find = (stems: string[]) => {
      for (const s of stems) {
        for (const ext of IMAGE_EXT) {
          const hit = lower.get(`${s}.${ext}`.toLowerCase())
          if (hit) return this.fileUrl(join(dir, hit))
        }
      }
      return undefined
    }
    const b = base.toLowerCase()
    return {
      poster: find([
        ...(b ? [`${b}-poster`, `${b}`] : []),
        ...(folderLevel || b ? ['poster', 'folder', 'cover', 'default'] : []),
      ]),
      fanart: find([...(b ? [`${b}-fanart`, `${b}-backdrop`] : []), 'fanart', 'backdrop', 'background']),
      thumb: b ? find([`${b}-thumb`, b]) : undefined,
    }
  }

  /** Signed URL for a local image (clients can't read arbitrary server files) */
  fileUrl (path: string) {
    const p = Buffer.from(path).toString('base64url')
    return `/api/libimg?p=${p}&s=${this.app.auth.sign('img:' + p)}`
  }

  resolveImage (p: string, s: string) {
    if (!this.app.auth.verify('img:' + p, s)) throw new HttpError(403, 'Bad signature')
    return Buffer.from(p, 'base64url').toString()
  }

  /**
   * After its name was read: an id from an .nfo or the file name says which title it is, and what is called something
   * else now is looked up again. A match chosen by hand stays, whatever the file says. True: it is to be looked up.
   */
  private matchAgain (id: string, isOther: boolean, tmdbId: number | undefined) {
    const cur = this.db.get<{ data: string }>('SELECT data FROM art WHERE id = ?', id)
    const art: Art = cur ? JSON.parse(cur.data) : { id }
    if (art.manual !== undefined || (tmdbId && art.tmdbId === tmdbId)) return false
    if (!tmdbId && !(isOther && cur && tmdbOn(this.app.settings))) return false
    // Nothing of the other title may stay, or this one has its poster (but the age rating, until there is another:
    // a kids profile goes by it)
    const next: Art = { id, ...(art.cert ? { cert: art.cert } : {}), ...(tmdbId ? { tmdbId } : {}) }
    this.db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', id, JSON.stringify(next))
    this.app.changed(['matches'])
    return true
  }

  close () {
    clearInterval(this.timer)
    clearInterval(this.looking)
    for (const id of [...this.watched.keys()]) this.unwatch(id)
  }
}

// Your own movies and TV shows (like Jellyfin / Plex). Each library is a set of folders; scanning
// reads file names, .nfo files and local artwork, and ffprobes new files. Items show up in Movies
// and Series next to your IPTV content, under a virtual source per library.

import { open, readdir, stat, readFile } from 'node:fs/promises'
import { existsSync, type Stats } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import type { Library, Movie, Series, Episode, Source } from '@broadcastr/core/types'
import { hash, uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Catalog } from '../data/catalog'
import { HttpError } from '../http/router'
import { probe } from '../stream/probe'
import { movieParams, seriesParams, episodeParams, MOVIE_COLS, SERIES_COLS, EPISODE_COLS } from '../db/rows'
import { FolderWatch } from './watch'
import {
  VIDEO_EXT, IMAGE_EXT, isSample, parseMovieName, parseEpisodeName, showFolderOf, seasonFolderOf, readNfo,
  idHints,
} from './names'

const ph = (cols: string) => cols.split(',').map(() => '?').join(', ')

/** After a change: wait until nothing has happened for this long… (ms) */
const QUIET = 3000
/** …but no longer than this, for a folder in which something is always going on */
const PATIENCE = 60_000
/** A new file has to stay the same for this long, or it is still being copied */
const SETTLED = 2000
/** One that was still being copied is looked at again after this */
const AGAIN = 20_000
/** How often watched folders are looked through anyway: network drives rarely say that something changed */
const LOOK_EVERY = 15 * 60_000

interface KnownFile { path: string, item_id: string, size: number, mtime: number }
/**
 * What is in a library's folders. `lost`: folders that couldn't be read, so nothing is known about what is in them.
 * `gone`: folders that were listed a moment before and weren't there when they were opened
 */
interface Found {
  files: { path: string, root: string }[]
  dirs: string[]
  lost: string[]
  gone: string[]
  problem?: string
}
interface Watched {
  watch: FolderWatch
  /** posters and .nfo files that came or changed since the last scan */
  touched: Set<string>
  timer?: ReturnType<typeof setTimeout>
  since?: number
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isUnder = (path: string, dir: string) => path.startsWith(dir.endsWith(sep) ? dir : dir + sep)
/** A poster or .nfo: says something about the videos beside it */
const isBeside = (path: string) => ['nfo', ...IMAGE_EXT].includes(extname(path).slice(1).toLowerCase())
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code
const sameFile = (a: Stats, b: Stats) => a.size === b.size && a.mtimeMs === b.mtimeMs
/** Can it be read, and is anything in it? (a drive that is taken out often leaves its folder behind, empty) */
const hasSomething = (dir: string) => readdir(dir).then((names) => names.length > 0, () => false)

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

  private async walk (dir: string, root: string, found: Found, tv: boolean, depth = 0) {
    if (depth > 8) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) {
      // (a folder that was removed just now is gone; any other may be back in a moment)
      if (depth && codeOf(e) === 'ENOENT') { found.gone.push(dir); return }
      found.lost.push(dir)
      if (!depth) found.problem = `${root} can't be reached. Its titles are kept until it is back.`
      return
    }
    found.dirs.push(dir)
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('@')) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) await this.walk(p, root, found, tv, depth + 1)
      else if (e.isFile() && VIDEO_EXT.has(extname(e.name).slice(1).toLowerCase())) {
        if (!isSample(relative(root, p), tv)) found.files.push({ path: p, root })
      }
    }
  }

  /** Everything in the library's folders */
  private async look (lib: Library, known: Map<string, KnownFile>, auto: boolean): Promise<Found> {
    const found: Found = { files: [], dirs: [], lost: [], gone: [] }
    for (const root of lib.paths) {
      await this.walk(root, root, found, lib.kind === 'tv')
      // A folder that went while its library was looked through may be the drive going: then every folder after
      // it answers the same, and what is in those would be taken for deleted
      const went = found.gone.some((dir) => isUnder(dir, root)) && !found.lost.includes(root)
      if (went && !await hasSomething(root)) {
        found.lost.push(root)
        found.problem = `${root} can't be reached. Its titles are kept until it is back.`
      }
      // A drive that isn't connected is often an empty folder. Nobody asked for this scan, so
      // it doesn't take that for "everything was deleted"
      const empty = auto && !found.lost.includes(root) && !found.files.some((f) => isUnder(f.path, root))
      if (empty && [...known.keys()].some((p) => isUnder(p, root))) {
        found.lost.push(root)
        found.problem =
          `${root} is empty. Its titles are kept in case the drive isn't connected. If you removed them, press Scan.`
      }
    }
    return found
  }

  private async stats (paths: string[]): Promise<Map<string, Stats | null>> {
    const out = new Map<string, Stats | null>()
    // (a few at a time: each is a round trip on a network drive)
    for (let i = 0; i < paths.length; i += 16) {
      await Promise.all(paths.slice(i, i + 16).map(async (p) => out.set(p, await stat(p).catch(() => null))))
    }
    return out
  }

  /** Which of these files are still being written */
  private async unfinished (paths: string[], before: Map<string, Stats | null>): Promise<Set<string>> {
    const out = new Set<string>()
    if (!paths.length) return out
    await pause(SETTLED)
    const now = await this.stats(paths)
    for (const p of paths) {
      const a = before.get(p), b = now.get(p)
      if (!a || !b || !sameFile(a, b)) { out.add(p); continue }
      // Windows gives a file its full size at once, and keeps others out until the copy is done
      if (process.platform !== 'win32') continue
      try { await (await open(p, 'r')).close() } catch (e) { if (codeOf(e) === 'EBUSY') out.add(p) }
    }
    return out
  }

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
        'SELECT path, item_id, size, mtime FROM library_files WHERE library_id = ?',
        id
      ).map((r) => [r.path, r]))
      const found = await this.look(lib, known, auto)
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
      const stats = await this.stats(found.files.map((f) => f.path))
      const isUnchanged = (path: string) => {
        const prev = known.get(path), st = stats.get(path)
        return !!prev && !!st && prev.size === st.size && prev.mtime === Math.round(st.mtimeMs) && !isTouched(path)
      }
      const changed = found.files.map((f) => f.path).filter((p) => !isUnchanged(p))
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
      const unfinished = w ? await this.unfinished(changed, stats) : new Set<string>()
      if (unfinished.size) this.soon(id, AGAIN)
      if (quiet && changed.length === unfinished.size && missing.length === kept.length && !touched.size) {
        if (lib.status !== found.problem) this.patch(id, { status: found.problem })
        return
      }
      const files = found.files.filter((f) => !unfinished.has(f.path))
      for (const p of unfinished) { const r = known.get(p); if (r) kept.push(r) }
      // (listed, but it can't be looked at: removed this moment, or its drive is going. What is known of it stays)
      for (const f of files) { const r = stats.get(f.path) ? undefined : known.get(f.path); if (r) kept.push(r) }
      const seenFiles = new Set<string>()
      const fresh = new Set<string>()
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
        seenItems.series.add(r.item_id.slice(0, r.item_id.lastIndexOf(':')))
      }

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
          if (unchanged && isKept('movies', itemId)) continue
          fresh.add(itemId)
          const folder = dirname(f.path)
          const base = basename(f.path, extname(f.path))
          // "Movie (1999)/Movie (1999).mkv": the folder name is usually the cleanest
          const folderName = folder !== f.root ? basename(folder) : ''
          const parsed = folderName && /\b(19|20)\d{2}\b/.test(folderName)
            ? parseMovieName(folderName)
            : parseMovieName(base)
          const nfo = await this.nfo([join(folder, base + '.nfo'), join(folder, 'movie.nfo')])
          const media = await this.probe(f.path)
          const art = folder !== f.root
            ? await this.findImages(folder, base)
            : await this.findImages(folder, base, true)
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
            duration: media?.duration,
            media,
            path: f.path,
          }
          this.db.tx(() => {
            insMovie.run(...movieParams(m))
            insFile.run(f.path, id, itemId, 'movie', st.size, Math.round(st.mtimeMs))
          })
          if (nfo?.tmdbId || hints.tmdb) this.seedArt(itemId, nfo?.tmdbId ?? hints.tmdb!)
        } else {
          const showDir = showFolderOf(rel)
          const ep = parseEpisodeName(f.path, seasonFolderOf(rel))
          const showName = showDir ?? ep?.show ?? basename(f.path, extname(f.path))
          const seriesId = `${sid}:s:${hash(showName.toLowerCase())}`
          if (!seriesDone.has(seriesId)) {
            const showPath = showDir ? join(f.root, showDir) : dirname(f.path)
            const parsed = parseMovieName(showName)
            const nfo = await this.nfo([join(showPath, 'tvshow.nfo')])
            const art = await this.findImages(showPath, '', true)
            const s: Series & { extra?: Record<string, unknown> } = {
              id: seriesId, sourceId: sid, name: nfo?.title || parsed.title, group, year: nfo?.year || parsed.year,
              poster: art.poster, plot: nfo?.plot, rating: nfo?.rating, added: Math.round(st.mtimeMs),
              extra: art.fanart ? { backdrop: art.fanart } : undefined,
            }
            const existing = this.db.get<{ added: number | null }>('SELECT added FROM series WHERE id = ?', seriesId)
            if (existing?.added && existing.added > (s.added ?? 0)) s.added = existing.added
            insSeries.run(...seriesParams(s))
            seriesDone.set(seriesId, s)
            seenItems.series.add(seriesId)
            const hints = idHints(showName)
            if (nfo?.tmdbId || hints.tmdb) this.seedArt(seriesId, nfo?.tmdbId ?? hints.tmdb!)
          } else {
            // Newest episode decides "recently added"
            this.db.run(
              'UPDATE series SET added = MAX(COALESCE(added, 0), ?) WHERE id = ?',
              Math.round(st.mtimeMs), seriesId
            )
          }
          const epId = `${seriesId}:${hash(rel)}`
          seenItems.episodes.add(epId)
          if (unchanged && isKept('episodes', epId)) continue
          fresh.add(seriesId)
          const base = basename(f.path, extname(f.path))
          const nfo = await this.nfo([join(dirname(f.path), base + '.nfo')])
          const media = await this.probe(f.path)
          const thumb = await this.findImages(dirname(f.path), base)
          const e: Episode & { path: string } = {
            id: epId,
            seriesKey: seriesId,
            season: nfo?.season ?? ep?.season ?? 1,
            episode: nfo?.episode ?? ep?.episode ?? 0,
            title: nfo?.title || ep?.title || (ep ? `Episode ${ep.episode}` : base),
            plot: nfo?.plot,
            duration: media?.duration,
            media,
            image: thumb.thumb ?? thumb.poster,
            ext: extname(f.path).slice(1).toLowerCase(),
            airDate: nfo?.aired ?? ep?.date,
            path: f.path,
          }
          this.db.tx(() => {
            insEp.run(...episodeParams(e))
            insFile.run(f.path, id, epId, 'episode', st.size, Math.round(st.mtimeMs))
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
          this.db.run('DELETE FROM library_files WHERE path = ?', p)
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
  private async findImages (dir: string, base: string, folderLevel = false) {
    let names: string[] = []
    try { names = await readdir(dir) } catch { return {} as { poster?: string, fanart?: string, thumb?: string } }
    const lower = new Map(names.map((n) => [n.toLowerCase(), n]))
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

  /** An id from an .nfo or the file name lets TMDB matching skip the search */
  private seedArt (id: string, tmdbId: number) {
    const cur = this.db.get<{ data: string }>('SELECT data FROM art WHERE id = ?', id)
    const art = cur ? JSON.parse(cur.data) : { id }
    if (art.tmdbId === tmdbId || art.manual) return // a match fixed by hand wins over the file's hint
    this.db.run('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)', id, JSON.stringify({ ...art, tmdbId }))
    this.app.changed(['matches'])
  }

  close () {
    clearInterval(this.timer)
    clearInterval(this.looking)
    for (const id of [...this.watched.keys()]) this.unwatch(id)
  }
}

// Media servers: brings in the movies and shows of a Plex, Jellyfin or Emby server.
//
// Each server becomes a source ("srv:<id>") next to your library folders. Items keep the media
// server's own titles, artwork, plots and genres, and play straight from it (the original file,
// not a transcode), so they count as your own content: no provider connection is involved.
// The server's login stays here: stored addresses are paths, completed when something plays.

import type { MediaServer, Movie, Series, Episode, Source } from '@broadcastr/core/types'
import { uid } from '@broadcastr/core/lib/util'
import type { Skip } from '@broadcastr/core/lib/skips'
import type { App } from '../app'
import { HttpError } from '../http/router'
import { onlyPublic, upstream, UpstreamError } from '../net/fetch'
import { MOVIE_COLS, SERIES_COLS, EPISODE_COLS, movieParams, seriesParams, episodeParams } from '../db/rows'
import { media } from '../stream/urls'
import { PAGE, base, json, type Item, type Client } from './client'
import { plex } from './plex'
import { mbAuth, jellyfin } from './jellyfin'

const ph = (cols: string) => cols.split(',').map(() => '?').join(', ')
const sidOf = (id: string) => 'srv:' + id
/** plex.tv, for signing in with a code (overridable for tests) */
const PLEX_TV = () => process.env.BROADCASTR_PLEX_TV || 'https://plex.tv'

export class MediaServers {
  readonly syncing = new Map<string, { phase: string, done: number }>()
  private timer: ReturnType<typeof setInterval>
  private pins = new Map<string, { code: string, at: number }>()
  /** After a sync: new metadata is in */
  afterSync: (sourceId: string) => void = () => undefined

  constructor (private app: App) {
    app.reads(() => this.importsState())
    media.resolve = (sourceId, path) => {
      const s = this.get(sourceId.slice(4))
      if (!s || !path) throw new HttpError(404, 'The media server for this item was removed.')
      return this.client(s).sign(path)
    }
    this.timer = setInterval(() => {
      for (const s of this.list()) {
        if (s.enabled && (!s.lastSync || Date.now() - s.lastSync > 6 * 3600_000)) {
          void this.sync(s.id).catch(() => undefined)
        }
      }
    }, 30 * 60_000)
    this.timer.unref?.()
  }

  private get db () { return this.app.db }
  list (): MediaServer[] {
    return this.db.docs<MediaServer>('media_servers').all().sort((a, b) => a.name.localeCompare(b.name))
  }
  get (id: string) { return this.db.docs<MediaServer>('media_servers').get(id) }
  /** For clients: never the token */
  public (s: MediaServer): MediaServer & { syncing?: { phase: string, done: number } } {
    const { token, ...rest } = s
    return { ...rest, hasToken: !!token, syncing: this.syncing.get(s.id) }
  }

  private client (s: MediaServer): Client {
    return s.type === 'plex'
      ? plex(s, 'broadcastr-' + this.app.serverId)
      : jellyfin(s, 'broadcastr-' + this.app.serverId)
  }

  /** Asks a server for something. One chosen from outside the home doesn't lead to the home's other devices. */
  private ask<T> (s: MediaServer, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = this.client(s)
    return s.publicOnly ? onlyPublic.run(true, () => fn(c)) : fn(c)
  }

  /**
   * Intros and credits of a movie or episode that came from one of the servers (its id here ends in the
   * server's own)
   */
  async skips (itemId: string, duration?: number): Promise<Skip[]> {
    const parts = itemId.split(':')
    const s = this.get(parts[1])
    return s?.enabled ? this.ask(s, (c) => c.skips(parts[parts.length - 1], duration)) : []
  }

  /** A media server as a message calls it, by the source its films are under. Undefined: there is none. */
  nameOf (sourceId: string): string | undefined {
    const s = sourceId.startsWith('srv:') ? this.get(sourceId.slice(4)) : undefined
    return s && (s.name || { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby' }[s.type])
  }

  private looked = new Map<string, number>()
  /** One of its films turned out to be gone: its libraries are read again (once a minute at most) */
  lookAgain (sourceId: string) {
    const id = sourceId.slice(4)
    if (Date.now() - (this.looked.get(id) ?? 0) < 60_000) return
    this.looked.set(id, Date.now())
    void this.sync(id).catch(() => undefined)
  }

  virtualSources (): Source[] {
    return this.list().map((s) => ({
      id: sidOf(s.id),
      name: s.name,
      type: 'media' as const,
      mediaKind: s.type,
      enabled: s.enabled,
      proxy: 'off' as const,
      lastSync: s.lastSync,
      status: s.status,
      counts: { live: 0, movie: s.counts?.movies ?? 0, series: s.counts?.series ?? 0 },
    }))
  }

  /** Jellyfin / Emby: a user name and password become a token (the password is not kept) */
  private async login (s: MediaServer, password: string): Promise<{ token: string, userId: string }> {
    const r = await json<{ AccessToken?: string, User?: { Id?: string } }>(
      `${base(s.url)}/Users/AuthenticateByName`,
      mbAuth(s.type, 'broadcastr-' + this.app.serverId),
      { body: JSON.stringify({ Username: s.username ?? '', Pw: password }) }
    )
    if (!r.AccessToken || !r.User?.Id) {
      throw new HttpError(400, 'The media server did not sign in. Check the user name and password.')
    }
    return { token: r.AccessToken, userId: r.User.Id }
  }

  /** An API key has no user of its own: read as the first administrator */
  private async firstUser (s: MediaServer): Promise<string> {
    const users = await json<{ Id: string, Policy?: { IsAdministrator?: boolean } }[]>(
      `${base(s.url)}/Users`,
      mbAuth(s.type, 'broadcastr-' + this.app.serverId, s.token)
    )
    const u = users.find((x) => x.Policy?.IsAdministrator) ?? users[0]
    if (!u) throw new HttpError(400, 'That API key cannot see any users on the media server.')
    return u.Id
  }

  /** Fills in everything needed to talk to the server, and checks that it answers */
  private async connect (input: Partial<MediaServer> & { password?: string }, prev?: MediaServer) {
    if (input.type !== 'plex' && input.type !== 'jellyfin' && input.type !== 'emby') {
      throw new HttpError(400, 'Choose Plex, Jellyfin or Emby.')
    }
    let url = (input.url ?? '').trim()
    if (!url) throw new HttpError(400, 'Enter the address of the media server.')
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url
    try {
      new URL(url)
    } catch {
      throw new HttpError(400, 'That address is not valid. It looks like http://192.168.1.20:8096')
    }
    const s: MediaServer = {
      id: prev?.id ?? '',
      name: input.name?.trim() || prev?.name || '',
      type: input.type,
      url: base(url),
      token: input.token?.trim() || (prev && prev.url === base(url) ? prev.token : undefined),
      userId: input.userId ?? prev?.userId,
      username: input.username?.trim() || prev?.username,
      libraries: input.libraries ?? prev?.libraries,
      enabled: input.enabled !== false,
      lastSync: prev?.lastSync,
      counts: prev?.counts,
      publicOnly: input.publicOnly || undefined,
    }
    try {
      if (s.type !== 'plex') {
        if (input.password) {
          const l = await this.login(s, input.password)
          s.token = l.token
          s.userId = l.userId
        } else if (input.token?.trim() || !s.userId) {
          if (!s.token) throw new HttpError(400, 'Enter a user name and password, or an API key.')
          s.userId = await this.firstUser(s)
        }
      } else if (!s.token) throw new HttpError(400, 'Sign in to Plex, or paste a Plex token.')
      const c = this.client(s)
      const info = await c.info()
      s.sections = await c.sections()
      s.version = info.version
      if (!s.name) s.name = info.name
      s.status = undefined
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw new HttpError(e instanceof UpstreamError && e.status === 401 ? 401 : 502, (e as Error).message)
    }
    return s
  }

  /** Checks a server without saving it: its name and which libraries it has */
  async test (input: Partial<MediaServer> & { password?: string }) {
    const prev = input.id ? this.get(input.id) : undefined
    const s = await this.connect(input, prev)
    return { name: s.name, version: s.version, sections: s.sections ?? [] }
  }

  async save (input: Partial<MediaServer> & { password?: string }): Promise<MediaServer> {
    const prev = input.id ? this.get(input.id) : undefined
    const s = await this.connect(input, prev)
    s.id = prev?.id ?? uid()
    this.db.run('INSERT OR REPLACE INTO media_servers (id, data) VALUES (?, ?)', s.id, JSON.stringify(s))
    this.app.invalidateSources()
    this.app.changed(['sources', 'libraries'])
    // (being read already, as it was before: once more when that is done)
    if (this.syncing.has(s.id)) this.anew.add(s.id)
    void this.sync(s.id).catch((e) => this.app.log('warn', `media server ${s.name}: ${(e as Error).message}`))
    return s
  }

  /** Saved with other settings while they were being read */
  private anew = new Set<string>()

  private patch (id: string, patch: Partial<MediaServer>) {
    const cur = this.get(id)
    if (!cur) return
    this.db.run('UPDATE media_servers SET data = ? WHERE id = ?', JSON.stringify({ ...cur, ...patch }), id)
    this.app.invalidateSources()
    this.app.changed(['sources', 'libraries'])
  }

  remove (id: string) {
    this.forget(id)
    this.app.invalidateSources()
    this.app.changed(['sources', 'libraries', 'movies', 'series', 'groups', 'episodes'])
  }

  /** Takes a server and everything of it out of the database */
  private forget (id: string) {
    const sid = sidOf(id)
    this.db.tx(() => {
      this.db.run(
        'DELETE FROM art WHERE id IN (SELECT id FROM movies WHERE source_id = ? UNION SELECT id FROM series WHERE source_id = ?)',
        sid, sid
      )
      this.db.run('DELETE FROM movies WHERE source_id = ?', sid)
      this.db.run('DELETE FROM episodes WHERE series_key IN (SELECT id FROM series WHERE source_id = ?)', sid)
      this.db.run('DELETE FROM series WHERE source_id = ?', sid)
      this.db.run('DELETE FROM groups WHERE source_id = ?', sid)
      this.db.run('DELETE FROM media_servers WHERE id = ?', id)
    })
  }

  /** A signed address for a picture on the media server (clients never see the server's login) */
  private image (id: string, path?: string) {
    if (!path) return undefined
    const p = Buffer.from(path).toString('base64url')
    return `/api/srvimg?i=${id}&p=${p}&s=${this.app.auth.sign(`srvimg:${id}:${p}`)}`
  }

  /** Throws unless this address of a picture is one we gave out */
  checkImage (id: string, p: string, sig: string) {
    if (!this.app.auth.verify(`srvimg:${id}:${p}`, sig)) throw new HttpError(403, 'Bad signature')
  }

  /** Fetches a picture from the media server for a client */
  async openImage (id: string, p: string, sig: string): Promise<Response> {
    this.checkImage(id, p, sig)
    const s = this.get(id)
    if (!s) throw new HttpError(404, 'Image missing')
    const res = await this.ask(s, (c) => upstream(c.sign(Buffer.from(p, 'base64url').toString()), {
      timeout: 15_000,
      headers: { accept: 'image/*,*/*;q=0.5' },
    }))
    if (!res.ok) { res.body?.cancel().catch(() => undefined); throw new HttpError(404, 'Image missing') }
    return res
  }

  importsState () {
    const out: Record<string, unknown> = {}
    for (const [id, s] of this.syncing) {
      out[sidOf(id)] = {
        sourceId: sidOf(id),
        kind: 'content',
        phase: s.phase,
        detail: s.done ? `${s.done.toLocaleString()} items` : undefined,
      }
    }
    return out
  }

  /** Reads the server's libraries into Movies and Series; what is gone from the server is removed here */
  async sync (id: string) {
    const s = this.get(id)
    if (!s) throw new HttpError(404, 'No such media server')
    return this.ask(s, (c) => this.read(s, c))
  }

  private async read (s: MediaServer, c: Client) {
    const { id } = s
    if (this.syncing.has(id)) return
    this.anew.delete(id)
    const sid = sidOf(id)
    let done = 0
    const progress = (phase: string) => {
      this.syncing.set(id, { phase, done })
      this.app.importsChanged()
    }
    progress('Connecting')
    try {
      const all = await c.sections()
      if (!all.length && this.db.get('SELECT 1 FROM groups WHERE source_id = ? LIMIT 1', sid)) {
        throw new Error('It says it has no libraries. What was there before is kept.')
      }
      const chosen = all.filter((x) => !s.libraries?.length || s.libraries.includes(x.key))
      const insMovie = this.db.raw.prepare(`INSERT OR REPLACE INTO movies (${MOVIE_COLS}) VALUES (${ph(MOVIE_COLS)})`)
      const insSeries = this.db.raw.prepare(
        `INSERT OR REPLACE INTO series (${SERIES_COLS}) VALUES (${ph(SERIES_COLS)})`
      )
      const insEp = this.db.raw.prepare(
        `INSERT OR REPLACE INTO episodes (${EPISODE_COLS}) VALUES (${ph(EPISODE_COLS)})`
      )
      const getArt = this.db.raw.prepare('SELECT data FROM art WHERE id = ?')
      const putArt = this.db.raw.prepare('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)')
      const seen = { movies: new Set<string>(), series: new Set<string>(), episodes: new Set<string>() }
      const groups: { kind: 'movie' | 'series', name: string, count: number }[] = []
      /** The media server's own details, where TMDB has not already filled them in */
      const art = (itemId: string, it: Item) => {
        const row = getArt.get(itemId) as { data: string } | undefined
        let cur = row ? JSON.parse(row.data) as Record<string, unknown> : { id: itemId }
        // Its match was put right over there: nothing of the other title stays. (One chosen by hand here does)
        if (it.tmdbId && cur.tmdbId && cur.tmdbId !== it.tmdbId && cur.manual === undefined) cur = { id: itemId }
        const next = {
          ...cur,
          tmdbId: cur.tmdbId ?? it.tmdbId,
          plot: cur.plot ?? it.plot,
          genre: cur.genre ?? (it.genres?.length ? it.genres.join(', ') : undefined),
          year: cur.year ?? it.year,
          rating: cur.rating ?? it.rating,
          cert: it.cert ?? cur.cert,
        }
        if (JSON.stringify(next) !== JSON.stringify(cur)) putArt.run(itemId, JSON.stringify(next))
      }
      /**
       * Removed while it was read: nothing more is put in, and what was put in since is taken out again. Its
       * first reading went on to the end, and left films of a server that wasn't there, for good.
       */
      const removed = () => {
        if (this.get(id)) return false
        this.forget(id)
        this.app.changed(['movies', 'series', 'groups', 'episodes'])
        return true
      }
      /** False: the server was removed meanwhile, and that is all */
      const pages = async (label: string, fetchPage: (start: number) => Promise<Item[]>, each: (it: Item) => void) => {
        for (let start = 0; ; start += PAGE) {
          progress(label)
          const list = await fetchPage(start)
          if (removed()) return false
          this.db.tx(() => { for (const it of list) { each(it); done++ } })
          if (list.length < PAGE) return true
        }
      }
      for (const sec of chosen) {
        const group = sec.name
        if (sec.kind === 'movies') {
          let n = 0
          const read = await pages(`Reading ${sec.name}`, (start) => c.movies(sec, start), (it) => {
            if (!it.file) return
            const itemId = `${sid}:m:${it.id}`
            if (seen.movies.has(itemId)) return
            seen.movies.add(itemId); n++
            const m: Movie = {
              id: itemId,
              sourceId: sid,
              name: it.name,
              group,
              year: it.year,
              poster: this.image(id, it.poster),
              backdrop: this.image(id, it.backdrop),
              plot: it.plot,
              rating: it.rating,
              added: it.added,
              url: it.file,
              ext: it.ext,
              duration: it.duration,
              media: it.media,
            }
            insMovie.run(...movieParams(m))
            art(itemId, it)
          })
          if (!read) return
          groups.push({ kind: 'movie', name: group, count: n })
        } else {
          let n = 0
          const known = new Set<string>()
          const read = await pages(`Reading ${sec.name}`, (start) => c.shows(sec, start), (it) => {
            const seriesId = `${sid}:s:${it.id}`
            if (seen.series.has(seriesId)) return
            seen.series.add(seriesId); known.add(it.id); n++
            const x: Series & { extra?: Record<string, unknown> } = {
              id: seriesId,
              sourceId: sid,
              name: it.name,
              group,
              year: it.year,
              poster: this.image(id, it.poster),
              plot: it.plot,
              rating: it.rating,
              added: it.added,
              extra: it.backdrop ? { backdrop: this.image(id, it.backdrop) } : undefined,
            }
            insSeries.run(...seriesParams(x))
            art(seriesId, it)
          })
          if (!read) return
          const more = await pages(`Reading ${sec.name} episodes`, (start) => c.episodes(sec, start), (it) => {
            if (!it.file || !it.seriesId || !known.has(it.seriesId)) return
            const seriesId = `${sid}:s:${it.seriesId}`
            const epId = `${seriesId}:${it.id}`
            seen.episodes.add(epId)
            const e: Episode = {
              id: epId,
              seriesKey: seriesId,
              season: it.season ?? 1,
              episode: it.episode ?? 0,
              last: it.last,
              title: it.name,
              plot: it.plot,
              duration: it.duration,
              media: it.media,
              image: this.image(id, it.poster),
              url: it.file,
              ext: it.ext,
            }
            insEp.run(...episodeParams(e))
            if (it.added) {
              this.db.run('UPDATE series SET added = MAX(COALESCE(added, 0), ?) WHERE id = ?', it.added, seriesId)
            }
          })
          if (!more) return
          groups.push({ kind: 'series', name: group, count: n })
        }
        this.app.changed(sec.kind === 'movies' ? ['movies', 'groups'] : ['series', 'episodes', 'groups'])
      }
      if (removed()) return
      progress('Cleaning up')
      this.db.tx(() => {
        for (const r of this.db.all<{ id: string }>('SELECT id FROM movies WHERE source_id = ?', sid)) {
          if (!seen.movies.has(r.id)) this.db.run('DELETE FROM movies WHERE id = ?', r.id)
        }
        for (const r of this.db.all<{ id: string }>('SELECT id FROM series WHERE source_id = ?', sid)) {
          if (!seen.series.has(r.id)) {
            this.db.run('DELETE FROM series WHERE id = ?', r.id)
            this.db.run('DELETE FROM episodes WHERE series_key = ?', r.id)
            continue
          }
          for (const e of this.db.all<{ id: string }>('SELECT id FROM episodes WHERE series_key = ?', r.id)) {
            if (!seen.episodes.has(e.id)) this.db.run('DELETE FROM episodes WHERE id = ?', e.id)
          }
        }
        this.db.run('DELETE FROM groups WHERE source_id = ?', sid)
        let i = 0
        for (const g of groups) {
          if (g.count) {
            this.db.run(
              'INSERT OR REPLACE INTO groups (id, source_id, kind, name, count, sort) VALUES (?, ?, ?, ?, ?, ?)',
              `${sid}:${g.kind}:${g.name}`,
              sid,
              g.kind,
              g.name,
              g.count,
              i++
            )
          }
        }
      })
      this.patch(id, {
        lastSync: Date.now(),
        status: undefined,
        sections: all,
        counts: { movies: seen.movies.size, series: seen.series.size, episodes: seen.episodes.size },
      })
      this.app.changed(['movies', 'series', 'episodes', 'groups', 'sources', 'art'])
      this.app.log(
        'info',
        `media server ${s.name}: ${seen.movies.size} movies, ${seen.series.size} shows, ${seen.episodes.size} episodes`
      )
      this.afterSync(sid)
    } catch (e) {
      this.patch(id, { status: (e as Error).message })
      throw e
    } finally {
      this.syncing.delete(id)
      this.app.importsChanged()
      if (this.anew.has(id) && this.get(id)) {
        void this.sync(id).catch((e) => this.app.log('warn', `media server ${s.name}: ${(e as Error).message}`))
      }
    }
  }

  // ---------------------------------------------------------------- Plex sign-in with a code

  /** Starts a Plex sign-in: the person opens `url`, approves, and `plexPinCheck` then returns the token */
  async plexPinStart () {
    const clientId = 'broadcastr-' + this.app.serverId
    const r = await json<{ id: number, code: string }>(
      `${PLEX_TV()}/api/v2/pins?strong=true`,
      { 'X-Plex-Client-Identifier': clientId, 'X-Plex-Product': 'broadcastr' },
      { body: '{}' }
    )
    for (const [k, v] of this.pins) if (Date.now() - v.at > 30 * 60_000) this.pins.delete(k)
    this.pins.set(String(r.id), { code: r.code, at: Date.now() })
    const q = new URLSearchParams({ clientID: clientId, code: r.code, 'context[device][product]': 'broadcastr' })
    return { id: String(r.id), url: `https://app.plex.tv/auth#?${q}` }
  }

  async plexPinCheck (id: string): Promise<{ token?: string }> {
    const pin = this.pins.get(id)
    if (!pin) throw new HttpError(404, 'That sign-in has expired. Start again.')
    const r = await json<{ authToken?: string | null }>(
      `${PLEX_TV()}/api/v2/pins/${encodeURIComponent(id)}?code=${encodeURIComponent(pin.code)}`,
      { 'X-Plex-Client-Identifier': 'broadcastr-' + this.app.serverId }
    )
    if (r.authToken) this.pins.delete(id)
    return { token: r.authToken || undefined }
  }

  close () { clearInterval(this.timer) }
}

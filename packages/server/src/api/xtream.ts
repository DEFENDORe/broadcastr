// broadcastr as an Xtream Codes provider, for IPTV apps (TiviMate, IPTV Smarters, Kodi's add-ons…):
// /player_api.php, /get.php, /xmltv.php, /live|movie|series/<user>/<pass>/<id>.<ext>

import { isCategoryKey, MY_GROUP } from '@broadcastr/core/prefs'
import type { Channel, ItemKind, Movie, Series, User } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Viewer } from '../data/viewer'
import { channelsByIds } from '../db/rows'
import type { Art } from '@broadcastr/core/lib/artInfo'
import { HttpError, type Ctx } from '../http/router'
import { loadXtreamEpisodes } from '../import/xtream'
import type { Outputs, OutputServices } from './outputs'
import { b64, open, safeDecode, sqlTime } from './format'
import { FreshEpisodes } from './freshEpisodes'
import { longList, onlyHead } from './longAnswer'

const JSON_LIST = 'application/json; charset=utf-8'
/** A rating out of ten as one out of five */
const half = (rating: unknown) => (Number(rating) > 0 ? Math.round(Number(rating) * 5) / 10 : 0)
/** Seconds as "01:42:10" */
const hms = (s: number) => s > 0
  ? [s / 3600, (s % 3600) / 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':')
  : ''

/** A question from an app that has signed in */
interface Request { ctx: Ctx, user: User, viewer: Viewer }

export class XtreamApi {
  private episodes = new FreshEpisodes()

  constructor (private app: App, private s: OutputServices, private out: Outputs) {}

  /** One of the addresses a provider's server answers at */
  async serve (ctx: Ctx, p: string) {
    let user: User | null
    let rest: string[] = []
    const streamPath = /^\/(live|movie|series|timeshift)\/([^/]+)\/([^/]+)\/(.+)$/.exec(p)
    // Turned off by an admin: said before anybody's password is looked at
    const off = this.out.off(
      streamPath ? 'streams' : p === '/get.php' ? 'playlist' : p === '/xmltv.php' ? 'guide' : 'xtream',
      ctx
    )
    if (off) {
      if (p !== '/player_api.php') throw off
      // (an app shows its user what the server says here)
      return ctx.json({ user_info: { auth: 0, status: 'Disabled', message: off.message } })
    }
    if (streamPath) {
      user = this.out.userFor(safeDecode(streamPath[2]), safeDecode(streamPath[3]))
      rest = streamPath[4].split('/')
    } else {
      user = this.out.userFor(ctx.query.get('username'), ctx.query.get('password'))
    }
    // (a profile without a password is nobody's from outside, also by the login an app has for it)
    if (user && ctx.outside && !user.hasPassword) user = null
    if (!user) {
      if (this.app.tooManyFailures(ctx.ip)) throw new HttpError(429, 'Too many wrong passwords. Wait a few minutes.')
      this.app.noteFailure(ctx.ip)
      // (an app that sent a login, not every request that happens by)
      if (streamPath || ctx.query.get('username')) this.app.signIns?.note(ctx, { why: 'app' })
    }
    if (p === '/player_api.php' && !user) {
      return ctx.json({
        user_info: {
          auth: 0,
          status: 'Disabled',
          message: 'Wrong username or password. Find yours in broadcastr: Settings → Devices & apps.',
        },
      })
    }
    if (!user) throw new HttpError(401, 'Wrong username or password')
    ctx.user = user
    this.s.devices.follow(ctx)
    const viewer = this.s.userdata.viewer(user)

    if (streamPath) return this.stream(ctx, viewer, streamPath[1], rest)
    if (p === '/get.php') {
      return this.out.lists.m3u(ctx, user, ctx.query.get('type') !== 'm3u' && ctx.query.get('vod') !== '0')
    }
    if (p === '/xmltv.php') {
      if (onlyHead(ctx, 'application/xml; charset=utf-8')) return
      return this.out.lists.xmltv(ctx, open(await this.s.queries.channelsFor(viewer, 'all')), (c) =>
        `bcr${this.out.num(c.id)}`)
    }
    const q: Request = { ctx, user, viewer }
    switch (ctx.query.get('action') || '') {
      case '': return this.account(q)
      case 'get_live_categories': return this.categories(q, 'live')
      case 'get_vod_categories': return this.categories(q, 'movie')
      case 'get_series_categories': return this.categories(q, 'series')
      case 'get_live_streams': return this.channels(q)
      case 'get_vod_streams': return this.movies(q)
      case 'get_vod_info': return this.movie(q)
      case 'get_series': return this.shows(q)
      case 'get_series_info': return this.show(q)
      case 'get_short_epg': return this.guide(q, true)
      case 'get_simple_data_table': return this.guide(q, false)
      default: return ctx.json([])
    }
  }

  /** A channel, movie or episode by its number */
  private stream (ctx: Ctx, viewer: Viewer, kind: string, rest: string[]) {
    const n = Number(rest[rest.length - 1].replace(/\.[a-z0-9]+$/i, ''))
    const id = this.out.idOf(n)
    if (!id) throw new HttpError(404, 'No such stream')
    this.out.allowed(viewer, kind === 'live' ? 'live' : kind === 'movie' ? 'movie' : 'episode', id)
    if (kind === 'live') return this.out.liveStream(ctx, id, ctx.user!, 'IPTV app')
    if (kind === 'timeshift') throw new HttpError(501, 'Catch-up is not available through broadcastr yet')
    const it = this.s.vod.item(kind === 'movie' ? 'movie' : 'episode', id)
    ctx.appPlay = this.out.historyEntry(kind === 'movie' ? 'movie' : 'episode', id, it.title)
    return this.s.vod.serveFile(ctx, it)
  }

  // ---------------------------------------------------------------- what apps ask for, one action each

  /** Categories are numbers too */
  private category (key: string) { return this.out.num('cat:' + key) }

  /**
   * The categories something is in, for a list of them: the one that was asked for if it is a group an admin
   * made, else its provider's, and every group of an admin's it is in besides (apps that know `category_ids`
   * list it in each)
   */
  private categoriesOf (kind: ItemKind, asked: string | undefined) {
    const made = this.s.queries.customGroupsOf(kind)
    return (ids: string[], own: string) => {
      const custom = [...new Set(ids.flatMap((id) => made.get(id) ?? []))].map((k) => this.category(k))
      const first = asked?.startsWith(MY_GROUP) ? this.category(asked) : this.category(own)
      return { category_id: String(first), category_ids: [...new Set([first, this.category(own), ...custom])] }
    }
  }
  private categoryAsked (ctx: Ctx) {
    const n = ctx.query.get('category_id')
    return n ? this.out.idOf(Number(n))?.slice(4) : undefined
  }

  /** An app's first question: is the sign-in right, and what kind of server is this? */
  private account ({ ctx, user }: Request) {
    const base = this.out.base(ctx)
    const { hostname, port, protocol } = new URL(base)
    // (an app that makes its addresses from this needs the port of the kind it is told: ours for https may be another)
    const https = protocol === 'https:'
    return ctx.json({
      user_info: {
        username: this.out.appUsername(user),
        password: ctx.query.get('password'),
        message: 'broadcastr',
        auth: 1,
        status: 'Active',
        exp_date: null,
        is_trial: '0',
        active_cons: String(this.s.tuners.all().reduce(
          (n, t) => n + [...t.viewers.values()].filter((v) => v.userId === user.id).length,
          0
        )),
        created_at: String(Math.floor(((user as { created?: number }).created ?? Date.now()) / 1000)),
        max_connections: '10',
        allowed_output_formats: ['ts'],
      },
      server_info: {
        url: hostname,
        port: https ? '80' : port || '80',
        https_port: https ? port || '443' : '443',
        server_protocol: https ? 'https' : 'http',
        rtmp_port: '0',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        timestamp_now: Math.floor(Date.now() / 1000),
        time_now: sqlTime(Date.now()),
        process: true,
      },
    })
  }

  private categories ({ ctx, viewer }: Request, kind: ItemKind) {
    // (the groups an admin made come first, as in the group lists: they are categories like any other here)
    const groups = this.s.queries.groupsFor(viewer, kind, true).filter((g) =>
      !g.locked && !g.heading && (isCategoryKey(g.key) || g.key.startsWith(MY_GROUP)))
    return ctx.json(groups.map((g) => ({
      category_id: String(this.category(g.key)),
      category_name: g.sourceName ? `${g.name} (${g.sourceName})` : g.name,
      parent_id: 0,
    })))
  }

  private async channels ({ ctx, viewer }: Request) {
    if (onlyHead(ctx, JSON_LIST)) return
    const key = this.categoryAsked(ctx)
    const list = open(await this.s.queries.channelsFor(viewer, key ?? 'all'))
    await this.out.numberAll(list.map((c) => c.id))
    const groupKeys = new Map<string, string>()
    const groupOf = (c: Channel) => {
      const k = c.sourceId + '|' + c.group
      let g = groupKeys.get(k)
      if (g === undefined) { g = this.s.queries.groupKeyOf(c); groupKeys.set(k, g) }
      return g
    }
    const cats = this.categoriesOf('live', key)
    return longList(ctx, list, (part, from) => part.map((c, i) => ({
      num: c.num ?? from + i + 1,
      name: c.name,
      stream_type: 'live',
      stream_id: this.out.num(c.id),
      stream_icon: c.logo ?? '',
      epg_channel_id: `bcr${this.out.num(c.id)}`,
      added: '0',
      ...cats([c.id, ...(c.variants?.map((v) => v.id) ?? [])], groupOf(c) ?? ''),
      custom_sid: '',
      tv_archive: 0,
      direct_source: '',
      tv_archive_duration: 0,
    })))
  }

  private async movies ({ ctx, viewer }: Request) {
    if (onlyHead(ctx, JSON_LIST)) return
    const key = this.categoryAsked(ctx)
    const list = open(await this.s.queries.vodFor(viewer, 'movie', key ?? 'all')) as Movie[]
    await this.out.numberAll(list.map((m) => m.id))
    const cats = this.categoriesOf('movie', key)
    return longList(ctx, list, (part, from) => {
      const posters = this.artOf(part, "json_object('poster', json_extract(data, '$.poster'))")
      return part.map((m, i) => ({
        num: from + i + 1,
        name: m.name,
        stream_type: 'movie',
        stream_id: this.out.num(m.id),
        stream_icon: this.address(posters.get(m.id)?.poster || m.poster),
        rating: m.rating ?? '',
        rating_5based: half(m.rating),
        added: String(Math.floor((m.added ?? 0) / 1000)),
        ...cats([m.id], `${m.sourceId}:movie:${m.group}`),
        container_extension: m.ext || 'mp4',
        custom_sid: '',
        direct_source: '',
      }))
    })
  }

  private movie ({ ctx, viewer }: Request) {
    const id = this.out.idOf(Number(ctx.query.get('vod_id')))
    const m = id ? this.s.queries.movie(id) : undefined
    if (!m || !this.out.visible(viewer, 'movie', m)) return ctx.json({ info: {}, movie_data: {} })
    const a = this.s.meta.art(m.id)
    const long = Math.round(m.duration ?? m.media?.duration ?? (a?.runtime ?? 0) * 60)
    return ctx.json({
      info: {
        name: a?.title ?? m.name,
        o_name: m.name,
        cover_big: this.art(m.id, m.poster),
        movie_image: this.art(m.id, m.poster),
        backdrop_path: a?.backdrop ? [a.backdrop] : [],
        plot: a?.plot ?? m.plot ?? '',
        releasedate: m.year ?? a?.year ?? '',
        rating: a?.rating ?? m.rating ?? '',
        rating_5based: half(a?.rating ?? m.rating),
        genre: a?.genre ?? '',
        cast: a?.cast ?? '',
        actors: a?.cast ?? '',
        director: a?.director ?? '',
        youtube_trailer: a?.trailer ?? '',
        duration_secs: long,
        duration: hms(long),
        tmdb_id: a?.tmdbId ?? '',
      },
      movie_data: {
        stream_id: this.out.num(m.id),
        name: m.name,
        added: String(Math.floor((m.added ?? 0) / 1000)),
        category_id: String(this.category(`${m.sourceId}:movie:${m.group}`)),
        container_extension: m.ext || 'mp4',
        custom_sid: '',
        direct_source: '',
      },
    })
  }

  private async shows ({ ctx, viewer }: Request) {
    if (onlyHead(ctx, JSON_LIST)) return
    const key = this.categoryAsked(ctx)
    const list = open(await this.s.queries.vodFor(viewer, 'series', key ?? 'all')) as Series[]
    await this.out.numberAll(list.map((x) => x.id))
    const cats = this.categoriesOf('series', key)
    return longList(ctx, list, (part, from) => {
      const arts = this.artOf(part, 'data')
      return part.map((x, i) => {
        const a = arts.get(x.id)
        return {
          num: from + i + 1,
          name: x.name,
          series_id: this.out.num(x.id),
          cover: this.address(a?.poster || x.poster),
          plot: a?.plot ?? x.plot ?? '',
          cast: a?.cast ?? '',
          director: a?.director ?? '',
          genre: a?.genre ?? '',
          releaseDate: x.year ?? a?.year ?? '',
          last_modified: String(Math.floor((x.added ?? 0) / 1000)),
          rating: a?.rating ?? x.rating ?? '',
          rating_5based: half(a?.rating ?? x.rating),
          backdrop_path: a?.backdrop ? [a.backdrop] : [],
          youtube_trailer: a?.trailer ?? '',
          episode_run_time: String(a?.runtime ?? ''),
          ...cats([x.id], `${x.sourceId}:series:${x.group}`),
        }
      })
    })
  }

  /** A show with its episodes, by season */
  private async show ({ ctx, viewer }: Request) {
    const id = this.out.idOf(Number(ctx.query.get('series_id')))
    const x = id ? this.s.queries.series(id) : undefined
    if (!x || !this.out.visible(viewer, 'series', x)) return ctx.json({ seasons: [], info: {}, episodes: {} })
    let eps = this.s.queries.episodes(x.id)
    // Xtream providers give a show's episodes on demand
    const src = this.app.source(x.sourceId)
    if (src?.type === 'xtream' && src.enabled && x.seriesId !== undefined) {
      await this.episodes.ready(x, eps.length > 0, this.s.meta.art(x.id)?.provider, async () => {
        await loadXtreamEpisodes(this.app.db, src, x)
        this.app.changed(['episodes'])
      })
      eps = this.s.queries.episodes(x.id)
    }
    await this.out.numberAll(eps.map((e) => e.id))
    const a = this.s.meta.art(x.id)
    const bySeason: Record<string, unknown[]> = {}
    for (const e of eps) {
      const info = a?.tmdbId ? this.s.meta.cachedSeason(a.tmdbId, e.season)?.[e.episode] : undefined
      ;(bySeason[String(e.season)] ??= []).push({
        id: String(this.out.num(e.id)),
        episode_num: e.episode,
        title: info?.name && /^(episode|ep\.?)\s*\d+$|^S\d+\s*E\d+/i.test(e.title) ? info.name : e.title,
        container_extension: e.ext || 'mp4',
        info: {
          plot: e.plot ?? info?.overview ?? '',
          duration_secs: Math.round(e.duration ?? e.media?.duration ?? 0),
          movie_image: info?.still ? info.still : this.art(x.id, x.poster),
          releasedate: info?.air ?? '',
        },
        season: e.season,
        custom_sid: '',
        added: '0',
        direct_source: '',
      })
    }
    return ctx.json({
      seasons: Object.keys(bySeason).map((n) => ({
        season_number: Number(n),
        name: `Season ${n}`,
        episode_count: bySeason[n].length,
        cover: this.art(x.id, x.poster),
      })),
      info: {
        name: a?.title ?? x.name,
        cover: this.art(x.id, x.poster),
        plot: a?.plot ?? x.plot ?? '',
        genre: a?.genre ?? '',
        cast: a?.cast ?? '',
        director: a?.director ?? '',
        youtube_trailer: a?.trailer ?? '',
        episode_run_time: String(a?.runtime ?? ''),
        last_modified: String(Math.floor((x.added ?? 0) / 1000)),
        releaseDate: x.year ?? a?.year ?? '',
        rating: a?.rating ?? x.rating ?? '',
        rating_5based: half(a?.rating ?? x.rating),
        backdrop_path: a?.backdrop ? [a.backdrop] : [],
        category_id: String(this.category(`${x.sourceId}:series:${x.group}`)),
      },
      episodes: bySeason,
    })
  }

  /** What is on a channel: the next few programmes (`short`), or a few days of them */
  private guide ({ ctx, viewer }: Request, short: boolean) {
    const id = this.out.idOf(Number(ctx.query.get('stream_id')))
    // (what may not be played isn't told about either)
    try { if (id) this.out.allowed(viewer, 'live', id) } catch { return ctx.json({ epg_listings: [] }) }
    const ch = id ? this.s.queries.guides.withGuide(channelsByIds(this.app.db, [id]))[0] : undefined
    if (!ch?.epgKey) return ctx.json({ epg_listings: [] })
    const now = Date.now()
    const list = this.s.queries.programmes.programmes(
      [ch.epgKey],
      short ? now - 3600_000 : now - 86400_000,
      now + (short ? 12 : this.app.settings.guideDays * 24) * 3600_000
    )[ch.epgKey]
      ?? []
    const limit = Number(ctx.query.get('limit')) || (short ? 4 : 5000)
    const rows = (short ? list.filter((p) => p.stop > now) : list).slice(0, limit)
    return ctx.json({
      epg_listings: rows.map((p, i) => ({
        id: String(i + 1),
        epg_id: String(this.out.num(ch.id)),
        title: b64(p.title),
        lang: '',
        start: sqlTime(p.start),
        end: sqlTime(p.stop),
        description: b64(p.desc),
        channel_id: `bcr${this.out.num(ch.id)}`,
        start_timestamp: String(Math.floor(p.start / 1000)),
        stop_timestamp: String(Math.floor(p.stop / 1000)),
        now_playing: p.start <= now && p.stop > now ? 1 : 0,
        has_archive: 0,
      })),
    })
  }

  /** What is known of some titles, asked for at once: one by one, a hundred thousand held everything up for seconds */
  private artOf (list: { id: string }[], what: string) {
    return new Map(this.app.db.all<{ id: string, data: string }>(
      `SELECT id, ${what} AS data FROM art WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(list.map((x) => x.id))
    ).map((r) => [r.id, JSON.parse(r.data) as Art]))
  }

  /** Artwork address an outside app can load by itself (it has no broadcastr session for the image cache) */
  private art (id: string, fallback?: string) {
    return this.address(this.s.meta.art(id)?.poster || fallback)
  }
  private address (u: string | undefined) {
    return u && /^https?:\/\//i.test(u) ? u : ''
  }
}

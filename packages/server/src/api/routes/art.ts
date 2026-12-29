// Posters, TMDB details and matching, the image proxy, sports.

import { hasTeams } from '@broadcastr/core/sports/teams'
import { HttpError } from '../../http/router'
import { shaped } from '../../http/shape'
import type { Api } from './context'

export function artRoutes ({ r, app, s, me, viewer, found }: Api) {
  r.get('/api/art/:kind/:id', async (ctx) => {
    const kind = ctx.params.kind === 'series' ? 'series' : 'movie'
    const item = kind === 'movie' ? s.queries.movie(ctx.params.id) : s.queries.series(ctx.params.id)
    return ctx.json(await s.meta.enrich(kind, found(ctx, item)))
  })
  r.post('/api/art/posters', async (ctx) => {
    const b = shaped(await ctx.body<{ kind: 'movie' | 'series', ids?: string[] }>(), { ids: 'texts?' })
    return ctx.json(await s.meta.posters(b.kind, b.ids ?? []))
  })
  r.get('/api/details/:kind/:id', async (ctx) => {
    const kind = ctx.params.kind === 'series' ? 'series' : 'movie'
    const item = kind === 'movie' ? s.queries.movie(ctx.params.id) : s.queries.series(ctx.params.id)
    return ctx.json(await s.meta.details(kind, found(ctx, item), ctx.query.get('region') || 'US'))
  })
  // What TMDB knows of a programme that is on TV (data/onTv.ts): asked when somebody looks at one
  r.get('/api/tmdb/programme', async (ctx) => {
    const title = (ctx.query.get('title') ?? '').trim().slice(0, 200)
    const minutes = Math.max(0, Math.min(24 * 60, Number(ctx.query.get('minutes')) || 0))
    if (!title) return ctx.json(null)
    const region = (ctx.query.get('region') || 'US').slice(0, 2)
    return ctx.json(await s.onTv.about(title, minutes, region, new Set(s.catalog.enabledIds()), viewer(ctx)))
  })
  r.get('/api/tmdb/season', async (ctx) =>
    ctx.json(await s.meta.seasonInfo(
      ctx.query.get('series') ?? '',
      Number(ctx.query.get('tmdb')), Number(ctx.query.get('season'))
    )))
  r.get('/api/tmdb/person/:id', async (ctx) => ctx.json(await s.meta.person(Number(ctx.params.id))))
  r.post('/api/tmdb/inlibrary', async (ctx) => {
    const { recs } = await ctx.body<{ recs?: any[] }>()
    return ctx.json(s.meta.here.inLibrary(recs ?? [], new Set(s.catalog.enabledIds()), viewer(ctx)))
  })
  r.get('/api/tmdb/status', (ctx) => ctx.json({ on: s.meta.on, ...s.meta.stats }))
  // Fixing the TMDB match of a title from your own folders (Plex, Jellyfin and Emby keep their own)
  r.get('/api/meta/search', async (ctx) => {
    const kind = ctx.query.get('kind') === 'series' ? 'series' : 'movie'
    const q = (ctx.query.get('q') ?? '').trim()
    if (!q) return ctx.json([])
    try {
      return ctx.json(await s.meta.search(kind, q, ctx.query.get('year') || undefined))
    } catch (e) {
      throw new HttpError(400, (e as Error).message)
    }
  }, 'admin')
  // `ids`: the copies it is for, when a title is several files (else `id` alone). `alone`: they are a title of their
  // own from now on, apart from the others it was listed with. `auto`: by their names again, as before anybody chose.
  r.post('/api/meta/match', async (ctx) => {
    const b = await ctx.body<{
      kind: 'movie' | 'series', id: string, ids?: unknown, tmdbId: number | null, alone?: boolean, auto?: boolean
    }>()
    const kind = b.kind === 'series' ? 'series' : 'movie'
    const ids = Array.isArray(b.ids) && b.ids.length ? [...new Set(b.ids.map(String))].slice(0, 100) : [String(b.id)]
    const items = ids.map((id) => {
      const item = kind === 'movie' ? s.queries.movie(id) : s.queries.series(id)
      if (!item) throw new HttpError(404, 'Not found')
      if (!item.sourceId.startsWith('lib:')) {
        throw new HttpError(
          400, 'Only Local titles can be matched here. Plex, Jellyfin and Emby keep their own details.'
        )
      }
      return item
    })
    const tmdbId = Number(b.tmdbId) > 0 ? Math.floor(Number(b.tmdbId)) : null
    let first
    for (const item of items) {
      const art = b.auto ? await s.meta.matchByName(kind, item) : await s.meta.setMatch(kind, item, tmdbId, !!b.alone)
      first ??= art
    }
    return ctx.json(first)
  }, 'admin')
  r.post(
    '/api/tmdb/clear',
    (ctx) => {
      s.meta.clearCache()
      app.changed(['art'])
      return ctx.json({ ok: true })
    },
    'admin'
  )
  r.get('/api/img', (ctx) => s.images.serve(ctx))
  r.get('/api/srvimg', async (ctx) => {
    const [i, p, sig] = [ctx.query.get('i') ?? '', ctx.query.get('p') ?? '', ctx.query.get('s') ?? '']
    s.servers.checkImage(i, p, sig)
    return s.images.sendFrom(ctx, `${i}|${p}`, () => s.servers.openImage(i, p, sig))
  })
  r.get('/api/libimg', (ctx) =>
    s.images.sendLocal(ctx, s.library.beside.resolveImage(ctx.query.get('p') ?? '', ctx.query.get('s') ?? '')))

  r.get('/api/sports', async (ctx) => {
    const p = s.userdata.prefs(me(ctx).id)
    if (!p.sportsScores || !p.sportsLeagues.length) {
      return ctx.json({
        games: [],
        tomorrow: [],
        yesterday: [],
        older: [],
        channels: [],
        watch: [],
        progGame: [],
        replayed: [],
        tag: '',
        updated: Date.now(),
        error: null,
      })
    }
    // (`have`: the where-to-watch part the page has already; it is sent again only when it is another)
    const have = (ctx.query.get('have') ?? '').slice(0, 40) || undefined
    return ctx.json(await s.sports.get(viewer(ctx), p.sportsLeagues, Number(ctx.query.get('tz')) || 0, have))
  })
  // A league's teams, to pick favourites from (?league=<one of ours>)
  r.get('/api/sports/teams', async (ctx) => {
    const league = ctx.query.get('league') ?? ''
    if (!hasTeams(league)) throw new HttpError(404, 'There are no teams for this league.')
    return ctx.json(await s.sports.teams(league).catch(() => {
      throw new HttpError(502, "ESPN didn't answer. Try again in a moment.")
    }))
  })
  // One game's score by period, who scored, team numbers and players (?id=<league>:<event>)
  r.get('/api/sports/game', async (ctx) => {
    if (!s.userdata.prefs(me(ctx).id).sportsScores) throw new HttpError(404, 'Live scores are turned off.')
    const stats = await s.sports.stats(ctx.query.get('id') ?? '').catch(() => {
      throw new HttpError(502, "ESPN didn't answer. Try again in a moment.")
    })
    if (!stats) throw new HttpError(404, 'There are no details for this game yet.')
    return ctx.json(stats)
  })
}

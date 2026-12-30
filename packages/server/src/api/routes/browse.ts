// Reading the catalogue: groups, channels, movies, series, episodes, search, the guide.

import type { ItemKind, Movie, Series } from '@broadcastr/core/types'
import { KeptAnswers } from '../../http/kept'
import { HttpError, type Ctx } from '../../http/router'
import { loadXtreamEpisodes } from '../../import/xtream'
import { shaped } from '../../http/shape'
import type { Api } from './context'

/** A short list of ids somebody sent */
const ids = (v: unknown) => (Array.isArray(v) ? v.map(String).slice(0, 100) : [])

/**
 * A title as a list needs it. Its copies are told by their ids alone (the list shows how many there are, and
 * its page asks for them), and its plot is left out unless the list shows plots: together that was a quarter of
 * all movies and half of all series, ten megabytes and more to send and to read.
 */
const forList = (list: (Movie | Series)[], plots: boolean) => list.map((x) => {
  if (!x.versions && (plots || !x.plot)) return x
  const slim = { ...x } as Movie & Series
  if (x.versions) slim.versions = x.versions.map((v) => ({ id: v.id })) as Movie[] & Series[]
  if (!plots) delete slim.plot
  return slim
})

export function browseRoutes ({ r, app, s, me, viewer, found }: Api) {
  // The whole lists are kept as they were sent, and a page that still has one is told so (http/kept.ts)
  const kept = new KeptAnswers()
  r.get('/api/groups', async (ctx) => {
    const kind = (ctx.query.get('kind') || 'live') as ItemKind
    // (in steps: counting a big library in one go would hold up everything that plays)
    await s.queries.counts.first(viewer(ctx), kind)
    return ctx.json(s.queries.groupsFor(viewer(ctx), kind))
  })
  r.get('/api/channels', async (ctx) => {
    const who = viewer(ctx)
    const group = ctx.query.get('group') || 'all'
    const sort = ctx.query.get('sort') === 'name' ? 'name' : 'provider'
    const key = s.queries.channelsKey(who, group, sort)
    const make = () => s.queries.channelsFor(who, group, sort)
    return key ? kept.send(ctx, `${key}|${s.parental.marksKey}`, make) : ctx.json(await make())
  })
  r.get('/api/channels/:id', (ctx) => {
    const c = found(ctx, s.queries.channel(ctx.params.id), true)
    return ctx.json({ ...c, groupKey: s.queries.groupKeyOf(c) })
  })
  r.get('/api/channels/:id/streams', (ctx) => {
    const c = found(ctx, s.queries.channel(ctx.params.id), true)
    return ctx.json(s.queries.versions.streamsOf(viewer(ctx), c))
  })
  r.get('/api/vod', async (ctx) => {
    const kind = ctx.query.get('kind') === 'series' ? 'series' : 'movie'
    // (one of the three there are: the lists are kept by it, and not under whatever somebody sends)
    const asked = ctx.query.get('sort')
    const sort = asked === 'name' || asked === 'added' ? asked : 'provider'
    const who = viewer(ctx)
    const group = ctx.query.get('group') || 'all'
    const plots = ctx.query.get('plots') === '1'
    const key = s.queries.vodKey(who, kind, group, sort)
    const make = async () => forList(await s.queries.vodFor(who, kind, group, sort), plots)
    return key ? kept.send(ctx, `${key}|${plots}|${s.parental.marksKey}`, make) : ctx.json(await make())
  })
  // Discover: rows of what is watched, new and well thought of, and by genre, of the titles there are here
  r.get('/api/vod/discover', async (ctx) => {
    const kind = ctx.query.get('kind') === 'series' ? 'series' : 'movie'
    const rows = await s.queries.discover.rows(viewer(ctx), kind)
    return ctx.json(rows.map((row) => ({ ...row, items: forList(row.items, false) })))
  })
  r.get('/api/movies/:id', (ctx) => {
    return ctx.json(found(ctx, s.queries.movie(ctx.params.id)))
  })
  r.get('/api/series/:id', (ctx) => {
    return ctx.json(found(ctx, s.queries.series(ctx.params.id)))
  })
  r.get('/api/episodes/:id', (ctx) => {
    const e = s.queries.episode(ctx.params.id)
    if (!e) throw new HttpError(404, 'Not found')
    found(ctx, s.queries.series(e.seriesKey))
    return ctx.json(e)
  })
  r.get('/api/series/:id/episodes', async (ctx) => {
    const x = found(ctx, s.queries.series(ctx.params.id))
    const src = app.source(x.sourceId)
    const have = s.queries.episodes(x.id)
    // Xtream loads a show's episodes on demand (refreshed if older than a day or asked for)
    if (src?.type === 'xtream' && (ctx.query.get('refresh') === '1' || !have.length)) {
      if (await loadXtreamEpisodes(app.db, src, x)) app.changed(['episodes'])
      s.newEpisodes.note(x.id, me(ctx).id)
      return ctx.json(s.queries.episodes(x.id))
    }
    return ctx.json(have)
  })
  // Its page is open: which episodes were new to this person (they no longer are)
  r.post('/api/series/seen', async (ctx) => {
    const { ids } = await ctx.body<{ ids?: unknown }>()
    return ctx.json(s.newEpisodes.seen(me(ctx).id, Array.isArray(ids) ? ids.map(String).slice(0, 100) : []))
  })
  r.get('/api/versions', (ctx) => {
    const kind = ctx.query.get('kind') === 'series' ? 'series' : 'movie'
    const item = kind === 'movie'
      ? s.queries.movie(ctx.query.get('id') ?? '')
      : s.queries.series(ctx.query.get('id') ?? '')
    return ctx.json(s.queries.copies.versionsOf(viewer(ctx), kind, found(ctx, item)))
  })
  r.get('/api/search', async (ctx) => {
    await s.queries.names.first()
    return ctx.json(s.queries.names.search(viewer(ctx), ctx.query.get('q') ?? ''))
  })
  // The same once TMDB was asked for the names, posters and order of what was found (`more` in the answer above says
  // whether that is worth it). Null when it can't be: what the page has stays.
  r.get('/api/search/better', async (ctx) => {
    await s.queries.names.first()
    return ctx.json(await s.queries.names.better(viewer(ctx), ctx.query.get('q') ?? '').catch(() => null))
  })
  r.get('/api/search/programmes', async (ctx) => {
    // (nobody waits for it any more once the page has gone: the rest of the guide needn't be looked through)
    const gone = new AbortController()
    ctx.res.on('close', () => gone.abort())
    const who = viewer(ctx)
    const q = ctx.query.get('q') ?? ''
    const hits = await s.queries.programmes.search(who, q, 50, `${who.id}|${ctx.device ?? ctx.token}`, gone.signal)
      .catch((e) => {
        if (gone.signal.aborted) return null
        throw e
      })
    if (hits) return ctx.json(hits)
  })
  /** The guide channels a kids profile may hear of: those of the channels it has. Everybody else: all of them */
  const heard = (ctx: Ctx, keys: string[]) => {
    if (!viewer(ctx).kids) return keys
    const has = s.queries.channelsByEpgKeyCached(viewer(ctx))
    return keys.filter((k) => has.has(k))
  }
  r.post('/api/programmes', async (ctx) => {
    const b = await ctx.body<{ keys?: string[], from?: number, to?: number }>()
    shaped(b, { keys: 'texts?', from: 'number?', to: 'number?' })
    const now = Date.now()
    return ctx.json(s.queries.programmes.programmes(
      heard(ctx, b.keys ?? []).slice(0, 600),
      b.from ?? now - 13 * 3600_000, b.to ?? now + 9 * 86400_000
    ))
  })
  // ---- Guide match: which guide channel a channel has (an admin chooses, for everyone)
  r.get('/api/guide/channels', (ctx) => ctx.json(s.queries.guides.allGuideChannels()), 'admin')
  r.get('/api/guide/now', async (ctx) => ctx.json(await s.queries.programmes.allOnNow()), 'admin')
  r.post('/api/guide/now', async (ctx) =>
    ctx.json(s.queries.programmes.onNow(heard(ctx, ids((await ctx.body<{ keys?: unknown }>()).keys)))))
  r.post('/api/guide/of', async (ctx) =>
    ctx.json({ epgKey: s.queries.guides.guideOf(ids((await ctx.body<{ ids?: unknown }>()).ids)) }))
  r.get('/api/guide/match', (ctx) => ctx.json({ channels: s.queries.guides.pinnedCount() }), 'admin')
  r.post('/api/guide/match', async (ctx) => {
    const b = await ctx.body<{ ids?: unknown, epgKey?: unknown }>()
    const channels = ids(b.ids)
    if (!channels.length) throw new HttpError(400, 'Which channel?')
    s.queries.guides.setPins(channels, typeof b.epgKey === 'string' ? b.epgKey : undefined)
    await s.scheduler.rules.guideChanged(channels)
    return ctx.json({ ok: true })
  }, 'admin')
  // One channel of a guide whose times are off, by so many minutes: for everybody who has that guide channel
  r.get('/api/guide/shift', (ctx) => ctx.json({ minutes: s.shifts.of(ctx.query.get('key') ?? '') }), 'admin')
  r.post('/api/guide/shift', async (ctx) => {
    const b = await ctx.body<{ epgKey?: unknown, minutes?: unknown }>()
    s.shifts.set(typeof b.epgKey === 'string' ? b.epgKey : '', b.minutes)
    return ctx.json({ ok: true })
  }, 'admin')
  // The guide channels with each kind of programme on right now, for the filter above the guide. Every page with the
  // guide open asks every few minutes, so it is read from an index made for it (programmes_kinds in db/schema.ts).
  r.get('/api/guide/kinds-now', (ctx) => {
    const now = Date.now()
    const out: Record<string, string[]> = {}
    for (const r of app.db.all<{ epg_key: string, genre: string }>(
      'SELECT DISTINCT epg_key, genre FROM programmes WHERE start <= ? AND stop > ? AND genre IS NOT NULL', now, now
    )) (out[r.genre] ??= []).push(r.epg_key)
    return ctx.json(out)
  })
}

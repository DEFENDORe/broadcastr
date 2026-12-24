// What belongs to a profile: favourites, channel order, progress, continue watching, watch history, backup and restore.

import type { ItemKind, Source, EpgSource, Progress, Play, ManagedFilter } from '@broadcastr/core/types'
import { VERSION } from '../../app'
import { HttpError } from '../../http/router'
import { clientName } from '../../stream/vodInfo'
import type { Api } from './context'

const FILTERS: ManagedFilter[] = ['hidden', 'guide', 'version', 'joined', 'look']

export function userDataRoutes ({ r, app, s, me, isAdmin, viewer }: Api) {
  r.get('/api/favorites', (ctx) => ctx.json(s.userdata.favorites(me(ctx).id)))
  r.post('/api/favorites/toggle', async (ctx) => {
    const b = await ctx.body<{ itemId: string, kind: ItemKind }>()
    const on = s.userdata.toggleFavorite(me(ctx).id, b.itemId, b.kind)
    // (what it has now is what later episodes are new against)
    if (on && b.kind === 'series') s.newEpisodes.soon()
    return ctx.json({ on })
  })
  // Notifications on this person's phone (data/notify.ts)
  r.get('/api/notify', (ctx) => ctx.json(s.notifier.state(me(ctx))))
  r.post('/api/notify', async (ctx) => ctx.json(s.notifier.save(me(ctx), await ctx.body())))
  r.post('/api/notify/test', async (ctx) => { await s.notifier.test(me(ctx).id); return ctx.json({ ok: true }) })
  r.get('/api/chanprefs', (ctx) => ctx.json(s.queries.chanPrefs(me(ctx).id)))
  r.post('/api/chanprefs/move', async (ctx) => {
    const b = await ctx.body<{ ids: string[], id: string, dir: -1 | 1 }>()
    s.userdata.moveInOrder(me(ctx).id, b.ids, b.id, b.dir)
    return ctx.json({ ok: true })
  })
  // The order somebody put a list in (the channels of a group, or the groups of live TV, movies or series), and
  // which lists have one. No ids: as the provider has it again.
  r.get('/api/order', (ctx) => ctx.json(s.userdata.ordered(me(ctx).id)))
  r.post('/api/order', async (ctx) => {
    const b = await ctx.body<{ list?: unknown, ids?: unknown }>()
    const list = typeof b.list === 'string' ? b.list.slice(0, 300) : ''
    if (!list) throw new HttpError(400, 'Which list?')
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 5000) : []
    s.userdata.setOrder(me(ctx).id, list, [...new Set(ids)])
    return ctx.json({ ok: true })
  })
  // Settings → Channels: every channel, with what was chosen for it by hand, and choosing it there
  r.get('/api/manage/channels', async (ctx) => {
    const show = ctx.query.get('show')
    const limit = Math.min(500, Math.max(1, Number(ctx.query.get('limit')) || 100))
    return ctx.json(await s.queries.manage(
      viewer(ctx),
      (ctx.query.get('q') ?? '').slice(0, 100),
      FILTERS.find((f) => f === show) ?? 'all',
      limit
    ))
  })
  // One of them, by any of its versions: what it is a row of changes as versions are chosen and channels joined
  r.get('/api/manage/channel', async (ctx) => {
    const row = await s.queries.managedOf(viewer(ctx), ctx.query.get('id') ?? '')
    if (!row) throw new HttpError(404, 'That channel is no longer there.')
    return ctx.json(row)
  })
  // Channels that are one, where their names don't show it, and taking them apart again: for everybody
  const some = (ids: unknown) =>
    Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').slice(0, 200) : []
  r.post('/api/manage/join', async (ctx) => {
    s.joins.join(some((await ctx.body<{ ids?: unknown }>()).ids))
    return ctx.json({ ok: true })
  }, 'admin')
  r.post('/api/manage/apart', async (ctx) => {
    s.joins.apart(some((await ctx.body<{ ids?: unknown }>()).ids))
    return ctx.json({ ok: true })
  }, 'admin')
  // One version that isn't the same channel as the others of its name: a channel of its own from then on
  r.post('/api/manage/alone', async (ctx) => {
    s.joins.takeOut(String((await ctx.body<{ id?: unknown }>()).id ?? ''))
    return ctx.json({ ok: true })
  }, 'admin')
  // What a channel is called and the picture it has, in place of the provider's: for everybody
  r.post('/api/manage/look', async (ctx) => {
    const b = await ctx.body<{ ids?: unknown, name?: unknown, logo?: unknown }>()
    const ids = some(b.ids)
    if (!ids.length) throw new HttpError(400, 'Which channel?')
    s.looks.set(ids, { ...('name' in b ? { name: b.name } : {}), ...('logo' in b ? { logo: b.logo } : {}) })
    return ctx.json({ ok: true })
  }, 'admin')
  // Pictures it could have: those of channels called the same, anywhere
  r.get('/api/manage/pictures', async (ctx) => {
    const row = await s.queries.managedOf(viewer(ctx), ctx.query.get('id') ?? '')
    if (!row) throw new HttpError(404, 'That channel is no longer there.')
    const names = [row.name, row.given, ...(row.versions?.map((v) => v.name) ?? [])]
    return ctx.json(s.looks.pictures(names.filter((n): n is string => !!n), row.logo))
  }, 'admin')
  r.post('/api/manage/channels', async (ctx) => {
    const b = await ctx.body<{ ids?: unknown, hidden?: unknown, first?: unknown }>()
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
    if (!ids.length) throw new HttpError(400, 'Which channel?')
    const first = b.first === null ? null : typeof b.first === 'string' && ids.includes(b.first) ? b.first : undefined
    s.userdata.setChannels(me(ctx).id, ids, {
      ...(typeof b.hidden === 'boolean' ? { hidden: b.hidden } : {}),
      ...(first !== undefined ? { first } : {}),
    })
    return ctx.json({ ok: true })
  })
  r.post('/api/chanprefs/reset', async (ctx) => {
    const what = (await ctx.body<{
      what: 'hidden' | 'order' | 'version' | 'all' | 'guide' | 'joined' | 'look'
    }>()).what
    if (what === 'look') {
      if (!isAdmin(ctx)) throw new HttpError(403, 'Admins only')
      s.looks.clear()
    } else if (what === 'guide') {
      if (!isAdmin(ctx)) throw new HttpError(403, 'Admins only')
      const ids = [...s.queries.pins().keys()]
      // (and every channel whose guide was moved in time is on time again)
      s.shifts.clear()
      s.queries.clearPins()
      s.scheduler.rules.guideChanged(ids)
    } else if (what === 'joined') {
      if (!isAdmin(ctx)) throw new HttpError(403, 'Admins only')
      s.joins.clear()
    } else {
      s.userdata.resetChannelPrefs(me(ctx).id, what)
    }
    return ctx.json({ ok: true })
  })
  r.post('/api/chanprefs/:id', async (ctx) => {
    s.userdata.setChannelPref(me(ctx).id, ctx.params.id, await ctx.body())
    return ctx.json({ ok: true })
  })

  r.get('/api/progress', (ctx) =>
    ctx.json(s.userdata.progressFor(me(ctx).id, (ctx.query.get('ids') ?? '').split(',').filter(Boolean))))
  r.post('/api/progress/lookup', async (ctx) =>
    ctx.json(s.userdata.progressFor(me(ctx).id, ((await ctx.body<{ ids?: string[] }>()).ids ?? []).slice(0, 20_000))))
  r.post('/api/progress', async (ctx) => {
    const b = await ctx.body<Progress & { notify?: boolean, seen?: unknown }>()
    s.userdata.saveProgress(me(ctx).id, b)
    // (a provider's film: the parts that have played, of which the server can make pictures while it keeps them)
    if (b.seen) try { s.vod.played(s.vod.item(b.kind, b.itemId), b.seen) } catch { /* no such film any more */ }
    if (b.notify) s.userdata.progressChanged(me(ctx).id)
    return ctx.json({ ok: true })
  })
  // Seen to the end, or not at all, said by hand (an episode, a season of them, a film and its copies)
  r.post('/api/progress/mark', async (ctx) => {
    const b = await ctx.body<{ kind?: string, ids?: unknown, watched?: boolean }>()
    const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 2000) : []
    s.userdata.mark(me(ctx).id, b.kind === 'episode' ? 'episode' : 'movie', ids, !!b.watched)
    return ctx.json({ ok: true })
  })
  r.post('/api/progress/delete', async (ctx) => {
    const ids = (await ctx.body<{ ids: string[] }>()).ids ?? []
    for (const id of ids) app.db.run('DELETE FROM progress WHERE user_id = ? AND item_id = ?', me(ctx).id, id)
    return ctx.json({ ok: true })
  })
  r.get('/api/continue', (ctx) =>
    ctx.json(s.userdata.continueItems(
      me(ctx).id,
      (ctx.query.get('kinds') || 'movie,episode').split(',') as ('movie' | 'episode')[],
      Number(ctx.query.get('limit')) || 24
    )))
  r.post('/api/continue/hide', async (ctx) => {
    const b = await ctx.body<{ kind: 'movie' | 'episode', id: string }>()
    s.userdata.hideContinue(me(ctx).id, b.kind, b.id)
    return ctx.json({ ok: true })
  })
  r.get('/api/plays', (ctx) => ctx.json(s.userdata.plays(me(ctx).id)))
  r.post('/api/plays', async (ctx) => {
    const b = await ctx.body<{ play: Play, final?: boolean }>()
    s.userdata.savePlay(me(ctx).id, { ...b.play, client: clientName(ctx) }, !!b.final, ctx.device)
    return ctx.json({ ok: true })
  })
  r.get('/api/admin/plays', (ctx) => ctx.json(s.userdata.allPlays()), 'admin')
  r.del('/api/plays', (ctx) => { s.userdata.clearHistory(me(ctx).id); return ctx.json({ ok: true }) })
  r.get('/api/backup', (ctx) => {
    const data: Record<string, unknown> = {
      app: 'broadcastr',
      version: VERSION,
      exported: Date.now(),
      user: { ...s.userdata.exportUser(me(ctx).id), groups: s.myGroups.export(me(ctx).id) },
    }
    if (isAdmin(ctx)) {
      data.sources = app.sources()
      data.epg = s.catalog.epgs()
      data.serverSettings = app.settings
      data.rules = s.scheduler.rules.list()
      data.libraries = s.library.list()
    }
    ctx.res.setHeader(
      'content-disposition',
      `attachment; filename="broadcastr-backup-${new Date().toISOString().slice(0, 10)}.json"`
    )
    return ctx.json(data)
  })
  r.post('/api/restore', async (ctx) => {
    const b = await ctx.body<any>()
    const user = b.user ?? {}
    s.userdata.importUser(me(ctx).id, user)
    s.myGroups.import(me(ctx).id, user.groups)
    let sources = 0
    if (isAdmin(ctx)) {
      for (const src of (b.sources ?? []) as Source[]) {
        if (src.type !== 'xtream' && src.type !== 'm3u') continue
        // (when it was last read says something about the server it comes from: here it is read now)
        s.catalog.saveSource({ ...src, lastSync: undefined, status: undefined })
        sources++
      }
      for (const e of (b.epg ?? b.epgSources ?? []) as EpgSource[]) {
        if (e.url) s.catalog.saveEpg({ ...e, lastSync: undefined, status: undefined })
      }
      if (b.serverSettings) app.updateSettings(b.serverSettings)
      for (const rule of b.rules ?? []) s.scheduler.rules.save(rule)
      if (sources) setTimeout(() => s.catalog.autoRefresh(), 500)
    }
    return ctx.json({ ok: true, sources })
  })
}

// What belongs to a profile: favourites, channel order, progress, continue watching, watch history, backup and restore.

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ItemKind, Library, Source, EpgSource, Progress, Play, ManagedFilter } from '@broadcastr/core/types'
import { VERSION } from '../../app'
import { HttpError } from '../../http/router'
import { clientName } from '../../stream/vodInfo'
import { shaped } from '../../http/shape'
import type { Api } from './context'

const FILTERS: ManagedFilter[] = ['hidden', 'guide', 'version', 'joined', 'look']

export function userDataRoutes ({ r, app, s, me, isAdmin, viewer, maySet, mayRead, readsPublic }: Api) {
  r.get('/api/favorites', (ctx) => ctx.json(s.userdata.favorites(me(ctx).id)))
  r.post('/api/favorites/toggle', async (ctx) => {
    const b = shaped(await ctx.body<{ itemId: string, kind: ItemKind }>(), { itemId: 'text', kind: 'text' })
    const on = s.userdata.toggleFavorite(me(ctx).id, b.itemId, b.kind)
    // (what it has now is what later episodes are new against)
    if (on && b.kind === 'series') s.newEpisodes.soon()
    return ctx.json({ on })
  })
  // Notifications on this person's phone (data/notify.ts)
  r.get('/api/notify', (ctx) => ctx.json(s.notifier.state(me(ctx))))
  r.post('/api/notify', async (ctx) => ctx.json(s.notifier.save(me(ctx), await ctx.body())))
  r.post('/api/notify/test', async (ctx) => { await s.notifier.test(me(ctx).id); return ctx.json({ ok: true }) })
  r.get('/api/chanprefs', (ctx) => ctx.json(s.queries.chanPrefs()))
  r.post('/api/chanprefs/move', async (ctx) => {
    const b = await ctx.body<{ ids: string[], id: string, dir: -1 | 1 }>()
    shaped(b, { ids: 'texts', id: 'text', dir: 'number' })
    s.userdata.moveInOrder(me(ctx).id, b.ids, b.id, b.dir)
    return ctx.json({ ok: true })
  })
  // The order of a list (the channels of a group, or the groups of live TV, movies or series), and which lists
  // have one: the server's lineup, an admin's to change. No ids: as the provider has it again. Only the order of
  // Favourites is a profile's own.
  r.get('/api/order', (ctx) => ctx.json(s.lineup.ordered()), 'admin')
  r.post('/api/order', async (ctx) => {
    const b = await ctx.body<{ list?: unknown, ids?: unknown }>()
    const list = typeof b.list === 'string' ? b.list.slice(0, 300) : ''
    if (!list) throw new HttpError(400, 'Which list?')
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 5000) : []
    if (list === 'fav') s.userdata.setFavOrder(me(ctx).id, [...new Set(ids)])
    else if (!isAdmin(ctx)) throw new HttpError(403, 'Admins only')
    else s.lineup.setOrder(list, [...new Set(ids)])
    return ctx.json({ ok: true })
  })
  // A provider's group left out of the lineup, or back in it
  r.post('/api/manage/group', async (ctx) => {
    const b = await ctx.body<{ id?: unknown, ids?: unknown, hidden?: unknown }>()
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id])
      .filter((x): x is string => typeof x === 'string' && !!x).slice(0, 5000).map((x) => x.slice(0, 500))
    if (!ids.length) throw new HttpError(400, 'Which group?')
    s.lineup.hideGroups(ids, b.hidden !== false)
    return ctx.json({ ok: true })
  }, 'admin')
  // Every group of a kind as the IPTV Manager lists them: under the names their provider gave them, and those
  // left out too, marked
  r.get('/api/manage/groups', async (ctx) => {
    const asked = ctx.query.get('kind')
    const kind = asked === 'movie' || asked === 'series' ? asked : 'live'
    await s.queries.counts.first(viewer(ctx), kind)
    return ctx.json(s.queries.groupsFor(viewer(ctx), kind, true, true))
  }, 'admin')
  // Settings → Channels: every channel, with what was chosen for it by hand, and choosing it there
  r.get('/api/manage/channels', async (ctx) => {
    const show = ctx.query.get('show')
    const limit = Math.min(500, Math.max(1, Number(ctx.query.get('limit')) || 100))
    return ctx.json(await s.queries.managed.find(
      viewer(ctx),
      (ctx.query.get('q') ?? '').slice(0, 100),
      FILTERS.find((f) => f === show) ?? 'all',
      limit
    ))
  }, 'admin')
  // One of them, by any of its versions: what it is a row of changes as versions are chosen and channels joined
  r.get('/api/manage/channel', async (ctx) => {
    const row = await s.queries.managed.of(viewer(ctx), ctx.query.get('id') ?? '')
    if (!row) throw new HttpError(404, 'That channel is no longer there.')
    return ctx.json(row)
  }, 'admin')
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
    const row = await s.queries.managed.of(viewer(ctx), ctx.query.get('id') ?? '')
    if (!row) throw new HttpError(404, 'That channel is no longer there.')
    const names = [row.name, row.given, ...(row.versions?.map((v) => v.name) ?? [])]
    return ctx.json(s.looks.pictures(names.filter((n): n is string => !!n), row.logo))
  }, 'admin')
  r.post('/api/manage/channels', async (ctx) => {
    const b = await ctx.body<{ ids?: unknown, hidden?: unknown, first?: unknown, archive?: unknown }>()
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
    if (!ids.length) throw new HttpError(400, 'Which channel?')
    const first = b.first === null ? null : typeof b.first === 'string' && ids.includes(b.first) ? b.first : undefined
    s.lineup.setChannels(ids, {
      ...(typeof b.hidden === 'boolean' ? { hidden: b.hidden } : {}),
      ...(first !== undefined ? { first } : {}),
      // (the version catch-up is played from: null for whichever keeps the longest)
      ...(b.archive === null ? { archive: null }
        : typeof b.archive === 'string' && ids.includes(b.archive) ? { archive: b.archive } : {}),
    })
    return ctx.json({ ok: true })
  }, 'admin')
  r.post('/api/chanprefs/reset', async (ctx) => {
    const what = (await ctx.body<{
      what: 'hidden' | 'order' | 'version' | 'groups' | 'guide' | 'joined' | 'look'
    }>()).what
    if (what === 'look') {
      s.looks.clear()
    } else if (what === 'guide') {
      const ids = [...s.queries.guides.pins().keys()]
      // (and every channel whose guide was moved in time is on time again)
      s.shifts.clear()
      s.queries.guides.clearPins()
      await s.scheduler.rules.guideChanged(ids)
    } else if (what === 'joined') {
      s.joins.clear()
    } else if (what === 'hidden' || what === 'order' || what === 'version' || what === 'groups') {
      s.lineup.reset(what)
    } else throw new HttpError(400, 'Put what back?')
    return ctx.json({ ok: true })
  }, 'admin')

  r.get('/api/progress', (ctx) =>
    ctx.json(s.userdata.progressFor(me(ctx).id, (ctx.query.get('ids') ?? '').split(',').filter(Boolean))))
  r.post('/api/progress/lookup', async (ctx) =>
    ctx.json(s.userdata.progressFor(
      me(ctx).id, (shaped(await ctx.body<{ ids?: string[] }>(), { ids: 'texts?' }).ids ?? []).slice(0, 20_000)
    )))
  r.post('/api/progress', async (ctx) => {
    const b = await ctx.body<Progress & { notify?: boolean, seen?: unknown }>()
    shaped(b, { itemId: 'text', kind: 'text', position: 'number', duration: 'number', title: 'text?' })
    s.userdata.saveProgress(me(ctx).id, b)
    // (a provider's film: the parts that have played, of which the server can make pictures while it keeps them)
    if (b.seen && b.kind !== 'recording') {
      try { s.vod.played(s.vod.item(b.kind, b.itemId), b.seen) } catch { /* no such film any more */ }
    }
    if (b.notify) s.userdata.progressChanged(me(ctx).id)
    return ctx.json({ ok: true })
  })
  // Seen to the end, or not at all, said by hand (an episode, a season of them, a film and its copies,
  // a recording)
  r.post('/api/progress/mark', async (ctx) => {
    const b = await ctx.body<{ kind?: string, ids?: unknown, watched?: boolean }>()
    const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 2000) : []
    s.userdata.mark(me(ctx).id, b.kind === 'episode' || b.kind === 'recording' ? b.kind : 'movie', ids, !!b.watched)
    return ctx.json({ ok: true })
  })
  r.post('/api/progress/delete', async (ctx) => {
    const ids = shaped(await ctx.body<{ ids?: string[] }>(), { ids: 'texts?' }).ids ?? []
    for (const id of ids) app.db.run('DELETE FROM progress WHERE user_id = ? AND item_id = ?', me(ctx).id, id)
    return ctx.json({ ok: true })
  })
  // Home's own rows for this profile, from what it watched (data/forYou.ts): slim, as a list has its titles
  r.get('/api/home/for-you', async (ctx) => {
    const rows = await s.forYou.rows(viewer(ctx))
    return ctx.json(rows.map((row) => ({
      ...row,
      items: row.items.map((x) => {
        const slim = { ...x, versions: x.versions?.map((v) => ({ id: v.id })) } as Record<string, unknown>
        delete slim.plot
        return slim
      }),
    })))
  })
  r.get('/api/continue', (ctx) =>
    ctx.json(s.userdata.continueItems(
      me(ctx).id,
      // (a page from before recordings were among them asks for these two, and says nothing of it)
      (ctx.query.get('kinds') || 'movie,episode').split(',') as Progress['kind'][],
      Number(ctx.query.get('limit')) || 24
    )))
  r.post('/api/continue/hide', async (ctx) => {
    const b = await ctx.body<{ kind: Progress['kind'], id: string }>()
    shaped(b, { kind: 'text', id: 'text' })
    s.userdata.hideContinue(me(ctx).id, b.kind, b.id)
    return ctx.json({ ok: true })
  })
  r.get('/api/plays', (ctx) => ctx.json(s.userdata.plays(me(ctx).id)))
  r.post('/api/plays', async (ctx) => {
    const b = await ctx.body<{ play: Play, final?: boolean }>()
    shaped(b, { play: 'thing' })
    shaped(b.play, {
      id: 'text', kind: 'text', itemId: 'text', groupId: 'text', title: 'text', sub: 'text?', image: 'text?',
      started: 'number', updated: 'number', seconds: 'number',
    })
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
      user: s.userdata.exportUser(me(ctx).id),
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
  /**
   * The libraries in a backup file, with those of their folders that are here: on another computer, or with a drive
   * that isn't plugged in, there may be none of them
   */
  const bringBack = (list: unknown, count: { back: number, foldersMissing: number }) => {
    for (const lib of (Array.isArray(list) ? list : []) as Library[]) {
      if (!Array.isArray(lib?.paths) || (lib.kind !== 'movies' && lib.kind !== 'tv')) continue
      const all = lib.paths.filter((p) => typeof p === 'string' && !!p.trim()).map((p) => resolve(p.trim()))
      const paths = all.filter((p) => existsSync(p))
      count.foldersMissing += all.length - paths.length
      const id = /^[\w-]{1,80}$/.test(lib.id) ? lib.id : undefined
      // (set up again by hand since: the same folder in two libraries has every film twice)
      const there = s.library.list().some((x) => x.id !== id && paths.some((p) => x.paths.includes(p)))
      if (!paths.length || there) continue
      s.library.save({ ...lib, id, name: String(lib.name ?? ''), paths })
      count.back++
    }
  }
  r.post('/api/restore', async (ctx) => {
    const b = await ctx.body<any>()
    const user = b.user ?? {}
    if (isAdmin(ctx)) {
      // (asked before anything is put back: refused half way, half of it would be there)
      maySet(ctx, b.serverSettings)
      for (const src of (b.sources ?? []) as Source[]) {
        const had = src.id ? app.source(src.id) : undefined
        mayRead(ctx, src.url, had?.url)
        mayRead(ctx, src.epgUrl, had?.epgUrl)
      }
      for (const e of (b.epg ?? b.epgSources ?? []) as EpgSource[]) {
        mayRead(ctx, e.url, e.id ? s.catalog.epg(e.id)?.url : undefined)
      }
    }
    s.userdata.importUser(me(ctx).id, user)
    let sources = 0
    const libraries = { back: 0, foldersMissing: 0 }
    if (isAdmin(ctx)) {
      // (which folders are a library is chosen at home; from outside the rest is put back without them)
      if (!ctx.outside || app.settings.adminOutside) bringBack(b.libraries, libraries)
      for (const src of (b.sources ?? []) as Source[]) {
        if (src.type !== 'xtream' && src.type !== 'm3u') continue
        // (when it was last read says something about the server it comes from: here it is read now)
        const publicOnly = readsPublic(ctx, src, src.id ? app.source(src.id) : undefined)
        s.catalog.saveSource({ ...src, lastSync: undefined, status: undefined, publicOnly })
        sources++
      }
      for (const e of (b.epg ?? b.epgSources ?? []) as EpgSource[]) {
        if (!e.url) continue
        const publicOnly = readsPublic(ctx, e, e.id ? s.catalog.epg(e.id) : undefined)
        s.catalog.saveEpg({ ...e, lastSync: undefined, status: undefined, publicOnly })
      }
      if (b.serverSettings) app.updateSettings(b.serverSettings)
      for (const rule of b.rules ?? []) await s.scheduler.rules.save(rule)
      if (sources) setTimeout(() => s.catalog.autoRefresh(), 500)
    }
    return ctx.json({ ok: true, sources, libraries })
  })
}

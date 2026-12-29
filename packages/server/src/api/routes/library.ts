// Your own media: library folders, parental controls and media servers (Plex, Jellyfin, Emby).

import type { MediaServer } from '@broadcastr/core/types'
import { HttpError } from '../../http/router'
import { shaped } from '../../http/shape'
import type { Api } from './context'

/** What is sent of a media server */
const SERVER = {
  id: 'text?', name: 'text?', type: 'text?', url: 'text?', token: 'text?', username: 'text?', password: 'text?',
} as const

export function libraryRoutes ({ r, app, s, me, isAdmin, unlockKey, pinTries, fromHome, asking, readsPublic }: Api) {
  // (with each library's folders, as they are on the server's disk: for whoever sets them up, and nobody else)
  r.get('/api/libraries', (ctx) =>
    ctx.json(s.library.list().map((l) => ({
      ...l,
      scanning: s.library.scanning.get(l.id),
      watching: s.library.watching.isWatching(l.id),
    }))), 'admin')
  r.post('/api/libraries', async (ctx) => {
    fromHome(ctx, 'Choosing which folders of the server are a library')
    const b = await ctx.body<Parameters<typeof s.library.save>[0]>()
    return ctx.json(s.library.save(shaped(b, { id: 'text?', name: 'text', kind: 'text', paths: 'texts' })))
  }, 'admin')
  r.del('/api/libraries/:id', (ctx) => { s.library.remove(ctx.params.id); return ctx.json({ ok: true }) }, 'admin')
  r.post(
    '/api/libraries/:id/scan',
    (ctx) => {
      void s.library.scan(ctx.params.id).catch((e) => s.catalog.tellAdmins((e as Error).message))
      return ctx.json({ ok: true })
    },
    'admin'
  )
  r.get('/api/fs', async (ctx) => {
    fromHome(ctx, "Looking through the server's folders")
    return ctx.json(await s.library.browse(ctx.query.get('path') || undefined))
  }, 'admin')
  // The file a movie of your own is, or those of a show's episodes, from the library's folder on
  r.get('/api/library/files', (ctx) => {
    const id = ctx.query.get('id') ?? ''
    const place = (x?: { sourceId: string }, path?: string) => (x ? s.library.placeOf(x.sourceId, path) : undefined)
    if (ctx.query.get('kind') === 'series') {
      const show = s.queries.series(id)
      const files: Record<string, string> = {}
      for (const e of show ? s.queries.episodes(show.id) : []) {
        const file = place(show, (e as { path?: string }).path)
        if (file) files[e.id] = file
      }
      return ctx.json({ files })
    }
    const movie = s.queries.movie(id)
    const file = place(movie, (movie as { path?: string } | undefined)?.path)
    return ctx.json({ files: file ? { [id]: file } : {} })
  }, 'admin')

  // Parental controls: the PIN, locks, and unlocking
  r.get('/api/parental', (ctx) => {
    const p = s.parental
    const base = { pin: p.pinSet, unlocked: p.isUnlocked(unlockKey(ctx)) }
    if (!isAdmin(ctx)) return ctx.json(base)
    const l = p.locks()
    const groups = l.groups.map((key) => {
      const g = app.db.get<{ name: string, kind: string, source_id: string }>(
        'SELECT name, kind, source_id FROM groups WHERE id = ?',
        key
      )
      return {
        key,
        name: g?.name ?? key.split(':').pop()!,
        kind: g?.kind ?? key.split(':').slice(-2, -1)[0],
        source: g ? app.source(g.source_id)?.name : undefined,
      }
    })
    const channels = l.channels.map((id) => {
      const c = s.queries.channel(id)
      return { id, name: c?.name ?? id, group: c?.group }
    })
    return ctx.json({ ...base, locks: { groups, channels } })
  })
  r.post('/api/parental/pin', async (ctx) => {
    const b = await ctx.body<{ pin?: string | null, current?: string }>()
    await s.parental.setPin(b.pin || null, b.current, pinTries(ctx))
    return ctx.json({ pin: s.parental.pinSet })
  }, 'admin')
  r.post('/api/parental/unlock', async (ctx) => {
    const { pin } = await ctx.body<{ pin: string }>()
    return ctx.json(await s.parental.unlock(pin, unlockKey(ctx), me(ctx).id, pinTries(ctx)))
  })
  r.post('/api/parental/relock', (ctx) => {
    s.parental.lockAgain(unlockKey(ctx), me(ctx).id)
    return ctx.json({ ok: true })
  })
  r.post('/api/parental/lock', async (ctx) => {
    const b = await ctx.body<{ kind: 'channel' | 'group', id: string, locked: boolean, pin?: string }>()
    // taking a lock off needs the PIN (or an unlocked sign-in); putting one on doesn't
    if (!b.locked && !s.parental.isUnlocked(unlockKey(ctx))) {
      if (!b.pin) throw new HttpError(403, 'Enter the parental PIN to remove a lock.', 'pin_required')
      if (!await s.parental.verify(b.pin, pinTries(ctx))) throw new HttpError(403, 'Wrong PIN.', 'bad_pin')
    }
    s.parental.setLock(b.kind === 'group' ? 'group' : 'channel', b.id, !!b.locked)
    return ctx.json({ ok: true })
  }, 'admin')

  // Media servers (Plex, Jellyfin, Emby)
  r.get('/api/servers', (ctx) => ctx.json(s.servers.list().map((x) => s.servers.public(x))), 'admin')
  r.post('/api/servers/test', async (ctx) => {
    const b = shaped(await ctx.body(), SERVER)
    return ctx.json(await asking(ctx, () => s.servers.test(b)))
  }, 'admin')
  r.post('/api/servers', async (ctx) => {
    const b = shaped(await ctx.body<Partial<MediaServer> & { password?: string }>(), SERVER)
    // (it is read again every few hours: one chosen outside goes on being asked on the internet only)
    const publicOnly = readsPublic(ctx, { url: b.url }, b.id ? s.servers.get(b.id) : undefined)
    return ctx.json(s.servers.public(await asking(ctx, () => s.servers.save({ ...b, publicOnly }))))
  }, 'admin')
  r.del(
    '/api/servers/:id',
    (ctx) => {
      s.servers.remove(ctx.params.id)
      return ctx.json({ ok: true })
    },
    'admin'
  )
  r.post(
    '/api/servers/:id/sync',
    (ctx) => {
      void s.servers.sync(ctx.params.id).catch((e) => s.catalog.tellAdmins((e as Error).message))
      return ctx.json({ ok: true })
    },
    'admin'
  )
  r.post('/api/servers/plex/pin', async (ctx) => ctx.json(await s.servers.plexPinStart()), 'admin')
  r.get('/api/servers/plex/pin/:id', async (ctx) => ctx.json(await s.servers.plexPinCheck(ctx.params.id)), 'admin')
}

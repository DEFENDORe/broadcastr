// Endpoints for the groups a profile makes itself (data/myGroups.ts): listing, making, renaming and removing
// them, and what is in each.

import type { ItemKind } from '@broadcastr/core/types'
import type { Api } from './context'

export function myGroupRoutes ({ r, s, me }: Api) {
  const some = (ids: unknown) =>
    Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').slice(0, 500) : []
  // Those of one kind; `item` (ids, with commas between) also says which of them have it
  r.get('/api/mygroups', (ctx) => ctx.json(s.myGroups.list(
    me(ctx).id,
    (ctx.query.get('kind') || 'live') as ItemKind,
    (ctx.query.get('item') ?? '').split(',').filter(Boolean).slice(0, 50)
  )))
  r.post('/api/mygroups', async (ctx) => {
    const b = await ctx.body<{ kind?: ItemKind, name?: unknown, items?: unknown }>()
    return ctx.json({ id: s.myGroups.create(me(ctx).id, b.kind ?? 'live', b.name, some(b.items)) })
  })
  r.get('/api/mygroups/:id', (ctx) => ctx.json(s.myGroups.items(me(ctx).id, ctx.params.id)))
  r.patch('/api/mygroups/:id', async (ctx) => {
    s.myGroups.rename(me(ctx).id, ctx.params.id, (await ctx.body<{ name?: unknown }>()).name)
    return ctx.json({ ok: true })
  })
  r.del('/api/mygroups/:id', (ctx) => {
    s.myGroups.remove(me(ctx).id, ctx.params.id)
    return ctx.json({ ok: true })
  })
  r.post('/api/mygroups/:id/items', async (ctx) => {
    const b = await ctx.body<{ ids?: unknown, on?: unknown }>()
    s.myGroups.set(me(ctx).id, ctx.params.id, some(b.ids), b.on !== false)
    return ctx.json({ ok: true })
  })
}

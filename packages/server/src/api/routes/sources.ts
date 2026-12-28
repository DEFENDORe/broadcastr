// IPTV sources (Xtream, M3U) and guide (XMLTV) sources: adding, refreshing, uploading, import progress.

import type { Source, EpgSource } from '@broadcastr/core/types'
import { HttpError } from '../../http/router'
import { minutesOff } from '../../data/guideShift'
import { publicSource } from '../../data/catalog'
import { xtreamFor, checkLogins } from '../../import/xtream'
import { upstream } from '../../net/fetch'
import { shaped } from '../../http/shape'
import type { Api } from './context'

export function sourceRoutes ({ r, app, s, isAdmin, mayRead, fromAway, asking, readsPublic }: Api) {
  r.get('/api/sources', (ctx) => ctx.json(s.catalog.all().map((x) => publicSource(x, isAdmin(ctx)))))
  r.post('/api/sources', async (ctx) => {
    const b = await ctx.body<Source & { refresh?: boolean }>()
    const { refresh, ...src } = b
    const had = app.source(src.id)
    mayRead(ctx, src.url, had?.url)
    mayRead(ctx, src.epgUrl, had?.epgUrl)
    src.publicOnly = readsPublic(ctx, src, had)
    const saved = s.catalog.saveSource(src)
    if (refresh) void s.catalog.importSource(saved.id).catch((e) => app.log('warn', String(e)))
    // Extra logins nobody has asked the provider about yet: find out now how many streams each
    // allows (and whether it is accepted) rather than at the next refresh
    else if (saved.type === 'xtream' && saved.logins?.some((l) => !l.account && !l.problem)) {
      void asking(ctx, () => checkLogins(saved))
        .then((logins) => s.catalog.patchSource(saved.id, { logins }))
        .catch(() => undefined)
    }
    return ctx.json(saved)
  }, 'admin')
  r.del('/api/sources/:id', (ctx) => { s.catalog.deleteSource(ctx.params.id); return ctx.json({ ok: true }) }, 'admin')
  r.post('/api/sources/:id/refresh', (ctx) => {
    const id = ctx.params.id
    if (id.startsWith('lib:')) {
      void s.library.scan(id.slice(4)).catch((e) => s.catalog.tellAdmins(String((e as Error).message)))
    } else if (id.startsWith('srv:')) {
      void s.servers.sync(id.slice(4)).catch((e) => s.catalog.tellAdmins(String((e as Error).message)))
    } else {
      void s.catalog.importSource(id, { withEpg: true })
        .catch((e) => s.catalog.tellAdmins(String((e as Error).message)))
    }
    return ctx.json({ ok: true })
  }, 'admin')
  r.post(
    '/api/sources/:id/cancel',
    (ctx) => { s.catalog.cancel(ctx.params.id); return ctx.json({ ok: true }) },
    'admin'
  )
  r.post('/api/sources/:id/upload', async (ctx) => {
    const src = app.source(ctx.params.id)
    if (!src) throw new HttpError(404, 'Save the source first.')
    await ctx.saveBody(s.catalog.uploadTarget(src.id))
    // (a playlist handed in outside the home is as one that was given an address there)
    s.catalog.patchSource(src.id, { url: undefined, publicOnly: fromAway(ctx) || undefined })
    void s.catalog.importSource(src.id).catch(() => undefined)
    return ctx.json({ ok: true })
  }, 'admin')
  r.post('/api/sources/test', async (ctx) => {
    const b = await ctx.body<Source>()
    if (b.type === 'xtream') {
      const a = await asking(ctx, () => xtreamFor(b).auth())
      const ui = a.user_info
      const main = `Signed in. Account ${ui?.status ?? 'active'}` +
        (ui?.exp_date ? ', expires ' + new Date(Number(ui.exp_date) * 1000).toLocaleDateString() : '') +
        (ui?.max_connections ? `, ${ui.max_connections} stream(s) at once` : '') + '.'
      // The extra logins are tried too, so a mistyped one shows up now and not as a channel that won't play
      const extra = Array.isArray(b.logins) && b.logins.length ? await asking(ctx, () => checkLogins(b)) : []
      const refused = extra.filter((l) => l.problem).map((l) => l.username)
      const more = !extra.length ? ''
        : refused.length ? ` Not accepted: ${refused.join(', ')}.`
          : ` The ${extra.length === 1 ? 'extra login works' : `${extra.length} extra logins work`} too.`
      return ctx.json({ ok: !refused.length, message: main + more })
    }
    const res = await asking(ctx, () => upstream(b.url!, { timeout: 15_000 }))
    res.body?.cancel().catch(() => undefined)
    if (!res.ok) throw new HttpError(400, `The playlist address answered HTTP ${res.status}.`)
    return ctx.json({ ok: true, message: 'The playlist address works.' })
  }, 'admin')

  // What a provider offers: catch-up, films, formats. For a login not saved yet, or a saved one
  r.post('/api/sources/offers', async (ctx) => {
    const gone = new AbortController()
    ctx.res.on('close', () => gone.abort())
    const b = await ctx.body<Source>()
    if (b.type !== 'xtream') {
      throw new HttpError(
        400,
        'Only a provider with a username and password (Xtream Codes) can be asked what it offers.'
      )
    }
    const found = await s.catalog.look({ ...b, publicOnly: readsPublic(ctx, b, undefined) }, gone.signal).catch((e) => {
      if (gone.signal.aborted) return null
      throw e
    })
    if (found) ctx.json(found)
  }, 'admin')

  r.get('/api/epg', (ctx) => ctx.json(s.catalog.epgs().map((e) =>
    (isAdmin(ctx) ? e : { ...e, url: undefined, status: undefined }))))
  r.post('/api/epg', async (ctx) => {
    const b = await ctx.body<EpgSource & { refresh?: boolean }>()
    shaped(b, { id: 'text?', name: 'text?', url: 'text?', order: 'number?' })
    const { refresh, ...e } = b
    const was = e.id ? s.catalog.epg(e.id) : undefined
    mayRead(ctx, e.url, was?.url)
    if ('shift' in e) e.shift = minutesOff(e.shift) || undefined
    e.publicOnly = readsPublic(ctx, e, was)
    const saved = s.catalog.saveEpg(e)
    // (a guide whose times were moved is read again: they are put right as it is read)
    const moved = !!was && (was.shift ?? 0) !== (saved.shift ?? 0)
    if ((refresh && saved.url) || moved) void s.catalog.importEpg(saved.id).catch(() => undefined)
    return ctx.json(saved)
  }, 'admin')
  r.del('/api/epg/:id', (ctx) => { s.catalog.deleteEpg(ctx.params.id); return ctx.json({ ok: true }) }, 'admin')
  r.post(
    '/api/epg/:id/refresh',
    (ctx) => { void s.catalog.importEpg(ctx.params.id).catch(() => undefined); return ctx.json({ ok: true }) },
    'admin'
  )
  r.post(
    '/api/epg/:id/cancel',
    (ctx) => { s.catalog.cancel('epg:' + ctx.params.id); return ctx.json({ ok: true }) },
    'admin'
  )
  // The order the guides are used in: the first that has programmes for a channel is its guide
  r.post(
    '/api/epg/order',
    async (ctx) => {
      const ids = (await ctx.body<{ ids?: unknown }>()).ids
      if (!Array.isArray(ids)) throw new HttpError(400, 'Which order?')
      s.catalog.orderEpgs(ids.filter((x): x is string => typeof x === 'string').slice(0, 1000))
      return ctx.json({ ok: true })
    },
    'admin'
  )
  r.post('/api/epg/:id/upload', async (ctx) => {
    const e = s.catalog.epg(ctx.params.id)
    if (!e) throw new HttpError(404, 'Save the guide first.')
    await ctx.saveBody(s.catalog.uploadTarget('epg-' + e.id))
    s.catalog.patchEpg(e.id, { url: undefined, fileName: ctx.query.get('name') ?? e.fileName })
    void s.catalog.importEpg(e.id).catch(() => undefined)
    return ctx.json({ ok: true })
  }, 'admin')

  r.get('/api/imports', (ctx) => ctx.json(app.imports()))
}

// Other apps: Xtream login, playlist and guide links and the HDHomeRun tuner (Settings → Devices & apps), and an M3U
// of every channel. What such an app then asks for is in api/outputs.ts.

import { attr, oneLine } from '../format'
import type { Api } from './context'

export function appRoutes ({ r, app, s, me, viewer, secure }: Api) {
  r.get('/api/out/info', (ctx) => ctx.json(s.outputs.info(ctx, me(ctx))))
  r.post('/api/out/password', (ctx) => {
    s.outputs.appPassword(me(ctx).id, true)
    return ctx.json(s.outputs.info(ctx, me(ctx)))
  })
  /** (an admin can turn each of these off) */
  const on = (what: 'playlist' | 'guide') => { const off = s.outputs.off(what); if (off) throw off }
  r.get('/api/out/playlist.m3u', (ctx) => { on('playlist'); return s.outputs.lists.m3u(ctx, me(ctx)) })
  r.get('/api/out/guide.xml', async (ctx) => {
    on('guide')
    return s.outputs.lists.xmltv(ctx, await s.queries.channelsFor(viewer(ctx), 'all'), (c) => c.id)
  })

  r.get('/api/playlist.m3u', async (ctx) => {
    on('playlist')
    const st = app.auth.streamToken(me(ctx).id)
    const base = `${secure(ctx) ? 'https' : 'http'}://${ctx.req.headers.host}`
    const list = await s.queries.channelsFor(viewer(ctx), 'all')
    const lines = ['#EXTM3U']
    for (const c of list) {
      const info =
        `tvg-id="${attr(c.tvgId)}" tvg-name="${attr(c.name)}" tvg-logo="${attr(c.logo)}" group-title="${attr(c.group)}"`
      lines.push(`#EXTINF:-1 ${info},${oneLine(c.name)}`, `${base}/api/live/${encodeURIComponent(c.id)}?st=${st}`)
    }
    ctx.res.writeHead(200, {
      'content-type': 'audio/x-mpegurl; charset=utf-8',
      'content-disposition': 'attachment; filename="broadcastr.m3u"',
    })
    ctx.res.end(lines.join('\n'))
  })
}

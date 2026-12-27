// Other apps: Xtream login, playlist and guide links and the HDHomeRun tuner (Settings → Devices & apps), and an M3U
// of every channel. What such an app then asks for is in api/outputs.ts.

import { attr, oneLine } from '../format'
import type { Ctx } from '../../http/router'
import type { Api } from './context'

export function appRoutes ({ r, app, s, me, viewer, secure }: Api) {
  // The address for away from home, once remote access works (Settings → Remote access)
  const away = () => {
    const a = s.remote.now?.state
    return a && a.mode !== 'off' && !a.doing ? a.url : undefined
  }
  const info = async (ctx: Ctx) => {
    const about = s.outputs.info(ctx, me(ctx))
    // (how many channels the tuner has is for whoever can change it)
    const channels = me(ctx).role === 'admin' ? await s.outputs.hdhr.size() : undefined
    return ctx.json({ ...about, hdhr: { ...about.hdhr, channels }, away: away() })
  }
  r.get('/api/out/info', info)
  r.post('/api/out/password', (ctx) => {
    s.outputs.appPassword(me(ctx).id, true)
    return info(ctx)
  })

  r.get('/api/playlist.m3u', async (ctx) => {
    // (an admin can turn it off)
    const off = s.outputs.off('playlist', ctx)
    if (off) throw off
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

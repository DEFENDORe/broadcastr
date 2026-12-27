// Reaching the server from outside the home (Settings → Remote access): how setting that up is going, and what
// an admin is told about how this device's own request arrived, and about a reverse proxy nobody vouched for.

import { netsOf, unknownProxy } from '../../http/whoAsks'
import type { Api } from './context'

export function remoteRoutes ({ r, app, s, fromHome }: Api) {
  r.get('/api/admin/remote', (ctx) => ctx.json({
    // How the request that asks this arrived: the way to see that a proxy is passed through properly
    you: { ip: ctx.ip, outside: ctx.outside, proxied: ctx.proxied, secure: ctx.secure },
    unknownProxy: unknownProxy(),
    badProxies: netsOf(app.settings.trustedProxies).bad,
    access: s.remote.now?.state,
  }), 'admin')
  r.post('/api/admin/remote/again', (ctx) => {
    fromHome(ctx, 'Setting up remote access')
    void s.remote.now?.again()
    return ctx.json({ ok: true })
  }, 'admin')
}

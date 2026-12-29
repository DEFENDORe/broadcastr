// Starts the broadcastr server: database, services, HTTP. Used by the CLI (main.ts) and embedded
// by the desktop app.

import http from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { App, STOPPED, VERSION } from './app'
import { routes } from './api/routes'
import { DEFAULT_PORT, type ServerOptions } from './config'
import { requestHandler } from './http/handle'
import { setHttpErrorLog } from './http/router'
import { isLoopback } from './net/fetch'
import { networkDiscovery } from './net/discovery'
import { lanAddresses } from './net/lan'
import { Remote } from './remote/remote'
import { startServices } from './services'
import { followFfmpeg } from './stream/chosenFfmpeg'
import { setFfLog } from './stream/ffmpeg'

export interface RunningServer {
  url: string
  port: number
  host: string
  app: App
  close: () => Promise<void>
  /** Listen on a different address (desktop: "let other devices connect") */
  rebind: (host: string) => Promise<void>
  /** What's going on right now (the desktop app keeps the computer awake while recording) */
  activity: () => { tuners: number, viewers: number, recordings: number }
}

const here = () => { try { return dirname(fileURLToPath(import.meta.url)) } catch { return process.cwd() } }

function defaultWebDir () {
  const candidates = [
    join(here(), 'web'),
    join(here(), '..', '..', 'web', 'dist'),
    join(process.cwd(), 'packages', 'web', 'dist'),
  ]
  return candidates.find((d) => existsSync(join(d, 'index.html'))) ?? candidates[0]
}

export async function startServer (opts: ServerOptions = {}): Promise<RunningServer> {
  const app = new App(opts)
  // A fault nobody caught belongs in the log people can look at, not only in the terminal. (The program that started
  // this server decides whether to go on: main.ts, the desktop app's server-host.ts.)
  const unexpected = (e: unknown) => app.log('error', `unexpected: ${e instanceof Error ? e.stack ?? e.message : e}`)
  process.on('uncaughtExceptionMonitor', unexpected)
  process.on('unhandledRejection', unexpected)
  setFfLog((level, msg) => app.log(level, msg))
  setHttpErrorLog((msg) => app.log('error', 'request failed: ' + msg))
  followFfmpeg(app, opts, here(), () => services.tuners.convertAnew())

  // First run of the desktop app: its owner becomes the admin (no password, they can add one later)
  if (!app.auth.hasUsers && opts.ownerName) await app.auth.createUser(opts.ownerName, 'admin')

  const services = startServices(app, here())
  const { outputs, tuners } = services

  const webDir = resolve(opts.webDir || defaultWebDir())
  if (!existsSync(join(webDir, 'index.html'))) {
    app.log('warn', `web client not found at ${webDir} (build it with: npm run build -w @broadcastr/web)`)
  }

  // Which build of the web client is being served: a page that has been open since before an update
  // finds out it is an old one (each build has a number, which the page asks for its files with)
  app.webBuild = () => {
    try {
      return /app\.js\?v=(\w+)/.exec(readFileSync(join(webDir, 'index.html'), 'utf8'))?.[1]
    } catch {
      return undefined
    }
  }

  const router = routes(app, services)
  const { onRequest, watchingAsIs } = requestHandler(app, { router, outputs, devices: services.devices, webDir })
  const server = http.createServer(onRequest)
  server.keepAliveTimeout = 65_000
  // (how long a request may take to arrive, an upload included; what is sent for hours isn't touched by it)
  server.requestTimeout = 3600_000

  let host = opts.host ?? (app.settings.allowRemote ? '0.0.0.0' : '127.0.0.1')
  const port = opts.port ?? Number(process.env.BROADCASTR_PORT || DEFAULT_PORT)
  const listen = (h: string) => new Promise<void>((resolveListen, reject) => {
    const onErr = (e: NodeJS.ErrnoException) => {
      server.off('listening', onOk)
      reject(
        e.code === 'EADDRINUSE'
          ? new Error(`Port ${port} is already in use. Is broadcastr already running? Use --port to pick another.`)
          : e
      )
    }
    const onOk = () => { server.off('error', onErr); resolveListen() }
    server.once('error', onErr)
    server.once('listening', onOk)
    server.listen(port, h)
  })
  await listen(host)
  const actualPort = (server.address() as { port: number }).port
  app.log(
    'info',
    `broadcastr ${VERSION} listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}  (data: ${app.paths.data})`
  )
  if (host === '0.0.0.0') {
    for (const ip of lanAddresses()) app.log('info', `  on your network: http://${ip}:${actualPort}`)
  }

  const discovery = networkDiscovery(app, actualPort)
  discovery(host === '0.0.0.0')
  // Chromecasts have to reach this server, to fetch what they play
  const cast = () => services.casts.begin(
    (isLoopback(host) || host === 'localhost') && !process.env.BROADCASTR_PRETEND_CAST ? undefined
      : { host: host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host, port: actualPort }
  )
  cast()
  // HDHomeRun discovery while the tuner is on and other devices may connect
  outputs.mainPort = actualPort
  outputs.hdhr.begin().catch((e) => app.log('warn', `numbers for the tuner's channels: ${(e as Error).message}`))
  const hdhrDiscovery = () => outputs.hdhr.discovery(!!app.settings.hdhrEnabled && host === '0.0.0.0', actualPort)
  hdhrDiscovery()
  app.onSettings((st, before) => {
    if (st.hdhrEnabled !== before.hdhrEnabled || st.allowRemote !== before.allowRemote) setTimeout(hdhrDiscovery, 500)
  })

  // Desktop app: "let other devices connect" switches between localhost only and the whole network
  if (opts.host === undefined) {
    app.onSettings((s, before) => {
      if (s.allowRemote === before.allowRemote) return
      const h = s.allowRemote ? '0.0.0.0' : '127.0.0.1'
      rebind(h).then(() => {
        discovery(h === '0.0.0.0')
        cast()
        app.log(
          'info',
          s.allowRemote
            ? `other devices can connect: ${lanAddresses().map((ip) => `http://${ip}:${actualPort}`).join(', ')}`
            : 'only this computer can connect now'
        )
      })
        .catch((e) => app.log('error', `couldn't change who can connect: ${e instanceof Error ? e.message : e}`))
    })
  }

  // Reachable from outside the home, if an admin turned that on
  const remote = services.remote.now = new Remote(app, { mainPort: actualPort, onRequest }).start()

  const close = async () => {
    app.log('info', STOPPED)
    await remote.stop()
    process.off('uncaughtExceptionMonitor', unexpected)
    process.off('unhandledRejection', unexpected)
    discovery(false)
    outputs.hdhr.discovery(false, 0)
    services.close()
    app.events.close()
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.() })
    app.db.close()
  }

  const { onRestart } = opts
  if (onRestart) {
    let going = false
    // (a moment later, so that whoever asked gets an answer)
    app.restart = () => {
      if (going) return
      going = true
      setTimeout(() => { void close().catch((e) => app.log('error', `closing: ${e}`)).then(onRestart) }, 400)
    }
  }

  async function rebind (h: string) {
    if (h === host) return
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.() })
    host = h
    await listen(h)
  }

  const activity = () => {
    const ts = tuners.info()
    return {
      tuners: ts.length,
      viewers: ts.reduce((n, t) => n + (t.viewers || 0), 0) + services.vod.watching.all.size + watchingAsIs(),
      recordings: services.recorder.activeAll().length,
    }
  }

  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    port: actualPort,
    host,
    app,
    close,
    rebind,
    activity,
  }
}

export { lanAddresses }

export { VERSION }

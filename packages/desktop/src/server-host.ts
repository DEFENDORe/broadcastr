// Runs the broadcastr server inside an Electron utility process, so heavy streaming work never
// slows down the app window. The main process sends {type:'start'} and gets {type:'ready'} back.

import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import net from 'node:net'

interface StartMsg {
  type: 'start'
  serverDir: string
  ports: number[]
  opts: { dataDir: string, ownerToken: string, ownerName: string, bundledFfmpeg?: string, webDir?: string }
}

type RunningServer = {
  url: string
  port: number
  close: () => Promise<void>
  activity: () => { tuners: number, viewers: number, recordings: number }
  app: { settings: { allowRemote: boolean } }
}

const port = (process as unknown as {
  parentPort: { on: (e: 'message', fn: (m: { data: unknown }) => void) => void, postMessage: (m: unknown) => void }
}).parentPort
const send = (m: unknown) => port.postMessage(m)

process.on('uncaughtException', (e) => console.error(`${new Date().toISOString()} [error] unexpected:`, e))
process.on('unhandledRejection', (e) => console.error(`${new Date().toISOString()} [error] unexpected (promise):`, e))

let srv: RunningServer | null = null
let timer: NodeJS.Timeout | null = null

const report = () => {
  if (srv) send({ type: 'activity', ...srv.activity(), allowRemote: srv.app.settings.allowRemote })
}

port.on('message', async ({ data }) => {
  const m = data as StartMsg | { type: 'stop' } | { type: 'activity' }
  if (m.type === 'start') {
    try {
      const mod = await import(pathToFileURL(join(
        m.serverDir,
        'index.mjs'
      )).href) as { startServer: (o: object) => Promise<RunningServer> }
      srv = await mod.startServer({
        ...m.opts,
        port: await freePort(m.ports),
        // (the app starts this process again when it ends, and reloads the window)
        onRestart: () => process.exit(0),
        log: (level: string, msg: string) => {
          console.log(`${new Date().toISOString()} [${level}] ${msg}`)
          if (level !== 'info') send({ type: 'log', level, msg })
        },
      })
      send({ type: 'ready', url: srv.url, port: srv.port })
      timer = setInterval(report, 10_000)
      report()
    } catch (e) {
      send({ type: 'failed', error: e instanceof Error ? e.message : String(e) })
    }
  } else if (m.type === 'stop') {
    if (timer) clearInterval(timer)
    try { await srv?.close() } catch {}
    send({ type: 'stopped' })
    process.exit(0)
  } else if (m.type === 'activity') {
    report()
  }
})

/**
 * The first of the preferred ports nothing else is using (so other devices get a stable address), else any free
 * one.
 */
async function freePort (ports: number[]) {
  const tryPort = (p: number) => new Promise<number | null>((resolve) => {
    const s = net.createServer()
    s.once('error', () => resolve(null))
    s.listen(p, '0.0.0.0', () => { const got = (s.address() as net.AddressInfo).port; s.close(() => resolve(got)) })
  })
  for (const p of ports) { const ok = await tryPort(p); if (ok) return ok }
  return (await tryPort(0)) ?? 0
}

// Runs the broadcastr server inside an Electron utility process, so heavy streaming work never
// slows down the app window. The main process sends {type:'start'} and gets {type:'ready'} back.

import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { freePort } from './freePort'

interface StartMsg {
  type: 'start'
  serverDir: string
  ports: number[]
  opts: { dataDir: string, ownerName: string, bundledFfmpeg?: string, webDir?: string }
}

type RunningServer = {
  url: string
  port: number
  close: () => Promise<void>
  activity: () => { tuners: number, viewers: number, recordings: number }
  app: { settings: { allowRemote: boolean, recordingsDir: string } }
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
  if (!srv) return
  const { allowRemote, recordingsDir } = srv.app.settings
  send({ type: 'activity', ...srv.activity(), allowRemote, recordingsDir: recordingsDir || undefined })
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

#!/usr/bin/env node
// broadcastr server from the command line.
//
//   node server.mjs                        http://localhost:7700, data in the OS app-data folder
//   node server.mjs --port 8000 --host 0.0.0.0 --data /srv/broadcastr --recordings /media/recordings
//   node server.mjs --ffmpeg /usr/local/bin/ffmpeg
//
// Environment: BROADCASTR_PORT, BROADCASTR_HOST, BROADCASTR_DATA, BROADCASTR_RECORDINGS, BROADCASTR_FFMPEG

import { spawn } from 'node:child_process'
import { startServer } from './server'

const args = process.argv.slice(2)
const opt = (name: string, env?: string) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : env ? process.env[env] : undefined
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`broadcastr server

  --port <n>          Port (default 7700)
  --host <addr>       Address to listen on (default 0.0.0.0: reachable from your network)
  --data <dir>        Database, timeshift buffers and caches
  --recordings <dir>  Where recordings are saved
  --web <dir>         Built web client to serve
  --ffmpeg <path>     ffmpeg binary (ffprobe is looked for next to it)
`)
  process.exit(0)
}

// Node prints a warning the first time node:sqlite is used; it's expected here
const emit = process.emitWarning
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  if (String((w as Error)?.message ?? w).includes('SQLite is an experimental feature')) return
  return (emit as (...a: unknown[]) => void).call(process, w, ...rest)
}) as typeof process.emitWarning

// A bug in one stream must not stop everyone's TV and recordings: log it and carry on
process.on('uncaughtException', (e) => console.error('[error] unexpected:', e))
process.on('unhandledRejection', (e) => console.error('[error] unexpected (promise):', e))

/** Starts this program again in its own place: same options, same terminal, same container */
function again () {
  const argv = [...process.execArgv, ...process.argv.slice(1)]
  // (newer Node versions, not on Windows: the process itself becomes the new one)
  const { execve } = process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void }
  if (execve && process.platform !== 'win32') {
    try {
      execve.call(process, process.execPath, [process.execPath, ...argv], process.env)
    } catch (e) {
      console.error('[warn] starting again as a new process:', e)
    }
  }
  // Otherwise this one stays, doing nothing but passing on how the new one ends
  // (a timer left over from the closed server may still go off here: it no longer matters)
  process.removeAllListeners('uncaughtException')
  process.on('uncaughtException', () => undefined)
  const next = spawn(process.execPath, argv, { stdio: 'inherit' })
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.removeAllListeners(sig)
    process.on(sig, () => next.kill(sig))
  }
  next.on('exit', (code) => process.exit(code ?? 1))
  next.on('error', (e) => { console.error(e); process.exit(1) })
}

startServer({
  port: opt('--port') ? Number(opt('--port')) : undefined,
  host: opt('--host', 'BROADCASTR_HOST') ?? '0.0.0.0',
  dataDir: opt('--data', 'BROADCASTR_DATA'),
  recordingsDir: opt('--recordings', 'BROADCASTR_RECORDINGS'),
  webDir: opt('--web'),
  ffmpeg: opt('--ffmpeg', 'BROADCASTR_FFMPEG'),
  onRestart: again,
}).then((srv) => {
  const stop = async () => {
    console.log('\nStopping…')
    await srv.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}).catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})

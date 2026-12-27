// Development: rebuilds the web client and server on change and restarts the server.
//   npm run dev            → http://localhost:7700 (data in ./.dev-data)
//   npm run dev -- --fake  → also starts the fake IPTV provider on :9900 (user demo / pass demo)

import { spawn } from 'node:child_process'
import { mkdirSync, watch } from 'node:fs'

const args = process.argv.slice(2)
const procs = []
// (also when this ends by a fault: the builders went on by themselves)
process.on('exit', () => { for (const p of procs) p.kill() })
const run = (cmd, a, opts = {}) => {
  const p = spawn(cmd, a, { stdio: 'inherit', ...opts })
  procs.push(p)
  return p
}

run(process.execPath, ['build.mjs', '--dev'], { cwd: 'packages/web' })
run(process.execPath, ['build.mjs', '--watch'], { cwd: 'packages/server' })
if (args.includes('--fake')) run(process.execPath, ['scripts/fake-provider.mjs', '--max', '2'])

let server = null
let timer = null
const start = () => {
  server?.kill()
  server = run(process.execPath, [
    '--enable-source-maps', 'packages/server/dist/server.mjs', '--data', '.dev-data', '--web',
    'packages/web/dist',
  ])
}
setTimeout(start, 1500)
// (nothing has been built yet in a fresh copy)
mkdirSync('packages/server/dist', { recursive: true })
watch('packages/server/dist', (_e, f) => {
  if (!f?.endsWith('.mjs')) return
  clearTimeout(timer)
  timer = setTimeout(() => { console.log('\n[dev] server changed, restarting…'); start() }, 300)
})

const stop = () => process.exit(0)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

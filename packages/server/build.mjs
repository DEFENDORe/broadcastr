// Bundles the server into dist/: server.mjs (CLI), index.mjs (for the desktop app to import),
// import-worker.mjs (playlist/guide parsing thread), backup-worker.mjs (backups), and copies the web client to
// dist/web. Beside them go broadcastr's license and those of what is built in.

import * as esbuild from 'esbuild'
import { cpSync, existsSync, readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { notices } from '../../scripts/notices.mjs'

const watch = process.argv.includes('--watch')
// (emptied, not removed: scripts/dev.mjs is watching this very folder)
mkdirSync('dist', { recursive: true })
for (const f of readdirSync('dist')) rmSync(join('dist', f), { recursive: true, force: true })

const opts = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  entryPoints: {
    server: 'src/main.ts',
    index: 'src/server.ts',
    'import-worker': 'src/import/worker.ts',
    'backup-worker': 'src/backup/worker.ts',
  },
  sourcemap: true,
  // (src/data/tmdbKey.ts: only the builds for the releases page have one)
  define: { __TMDB_KEY__: JSON.stringify((process.env.TMDB_API_KEY ?? '').trim()) },
  logLevel: 'info',
  legalComments: 'none',
  // Some deps use require(); give ESM bundles a working one
  banner: {
    js: [
      "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
      // node:sqlite prints an 'experimental' warning on first use; it's expected, so keep logs clean
      "{ const __ew = process.emitWarning; process.emitWarning = function (w, ...r) { if (String((w && w.message) || w).includes('SQLite is an experimental')) return; return __ew.call(process, w, ...r) } }",
    ].join('\n'),
  },
}

const copyWeb = () => {
  if (existsSync('../web/dist/index.html')) {
    rmSync('dist/web', { recursive: true, force: true })
    cpSync('../web/dist', 'dist/web', { recursive: true })
  }
}

if (watch) {
  const ctx = await esbuild.context(opts)
  await ctx.watch()
  copyWeb()
  console.log('Watching server sources…')
} else {
  await esbuild.build(opts)
  copyWeb()
  cpSync('../../LICENSE', 'dist/LICENSE.txt')
  writeFileSync('dist/THIRD-PARTY-NOTICES.txt', notices())
  console.log('Built server to ./dist')
}

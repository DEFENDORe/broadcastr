// Bundles the desktop app's own code into dist/. The server (../server/dist) and web client are
// built separately and copied in by electron-builder (see electron-builder.yml).

import * as esbuild from 'esbuild'
import { mkdirSync, rmSync } from 'node:fs'

rmSync('dist', { recursive: true, force: true })
mkdirSync('dist', { recursive: true })

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  legalComments: 'none',
}
await esbuild.build({
  ...common,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.cjs',
  format: 'cjs',
  external: ['electron'],
})
await esbuild.build({ ...common, entryPoints: ['src/server-host.ts'], outfile: 'dist/server-host.mjs', format: 'esm' })
console.log('Built desktop app to ./dist')

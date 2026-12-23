// Builds the web client into dist/, which the broadcastr server (and the desktop app) serves.
//
//   node build.mjs          → dist/
//   node build.mjs --dev    → rebuild dist/ on every save (run the server separately: npm start)

import * as esbuild from 'esbuild'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { oldStyles } from './oldStyles.mjs'

const dev = process.argv.includes('--dev')
const outdir = 'dist'
const buildId = Date.now().toString(36)

rmSync(outdir, { recursive: true, force: true })
mkdirSync(join(outdir, 'assets'), { recursive: true })
cpSync('public', outdir, { recursive: true })

const options = {
  bundle: true,
  minify: !dev,
  sourcemap: dev ? 'inline' : 'linked',
  // (Chrome 88 is what an Android TV box from 2021 has. A newer language feature is rewritten; a newer function of
  // the browser's isn't, so look one up before using it.)
  target: ['chrome88', 'firefox100', 'safari15.4'],
  define: {
    'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'),
    __BUILD_ID__: JSON.stringify(buildId),
  },
  logLevel: 'info',
  legalComments: 'none',
  entryPoints: { app: 'src/main.tsx' },
  outdir: join(outdir, 'assets'),
  format: 'esm',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  jsx: 'automatic',
  loader: { '.svg': 'text', '.woff2': 'file', '.woff': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  plugins: [{
    name: 'old-styles',
    setup: (build) => build.onEnd((r) => {
      if (r.errors.length) return
      const css = readFileSync(join(outdir, 'assets', 'app.css'), 'utf8')
      writeFileSync(join(outdir, 'assets', 'old.css'), oldStyles(css))
    }),
  }],
}

const writeHtml = () => {
  // index.html is the app; tv.html is the app enlarged for a TV
  for (const page of ['index.html', 'tv.html']) {
    const html = readFileSync(join('src', page), 'utf8')
    writeFileSync(join(outdir, page), html.replaceAll('%BUILD_ID%', buildId).replaceAll('%APP_NAME%', 'Broadcastr'))
  }
  writeFileSync(join(outdir, 'sw.js'), readFileSync('src/sw.js', 'utf8').replaceAll('%BUILD_ID%', buildId))
}

if (dev) {
  writeHtml()
  await (await esbuild.context(options)).watch()
  console.log('\n  Rebuilding dist/ on save. Run the server (npm start) to serve it; reload the page to pick changes up.\n')
} else {
  await esbuild.build(options)
  writeHtml()
  console.log(`\nBuilt web client to ./${outdir} (build ${buildId})`)
}

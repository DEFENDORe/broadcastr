// Builds the web client into dist/, which the broadcastr server (and the desktop app) serves.
//
//   node build.mjs          → dist/
//   node build.mjs --dev    → rebuild dist/ on every save (run the server separately: npm start)

import * as esbuild from 'esbuild'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress } from 'node:zlib'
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
  metafile: true,
  plugins: [{
    name: 'old-styles',
    setup: (build) => build.onEnd((r) => {
      if (r.errors.length) return
      const css = readFileSync(join(outdir, 'assets', 'app.css'), 'utf8')
      writeFileSync(join(outdir, 'assets', 'old.css'), oldStyles(css))
      writeHtml(r.metafile.outputs)
    }),
  }],
}

/** The files that some of the client's own can't start without, themselves left out: `assets/chunks/…` */
function partsOf (outputs, sources) {
  const all = new Set(Object.keys(outputs).filter((o) => sources.includes(outputs[o].entryPoint)))
  for (const o of all) for (const i of outputs[o].imports) if (i.kind === 'import-statement') all.add(i.path)
  return [...all].map((o) => o.slice(outdir.length + 1)).filter((o) => o !== 'assets/app.js')
}

const writeHtml = (outputs) => {
  // What the app starts with, and Home, which it mostly opens on (every device fetches that anyway, a little later):
  // named in the page, they are asked for at once, not each when the one before has said that it needs them
  const early = partsOf(outputs, ['src/main.tsx', 'src/views/HomeView.tsx'])
    .map((o) => `<link rel="modulepreload" href="${o}" />`).join('\n  ')
  // index.html is the app; tv.html is the app enlarged for a TV
  for (const page of ['index.html', 'tv.html']) {
    const html = readFileSync(join('src', page), 'utf8')
    writeFileSync(join(outdir, page), html.replaceAll('%BUILD_ID%', buildId).replaceAll('%APP_NAME%', 'Broadcastr')
      .replace('<!--%EARLY%-->', early))
  }
  const shell = JSON.stringify(partsOf(outputs, ['src/main.tsx']))
  writeFileSync(join(outdir, 'sw.js'), readFileSync('src/sw.js', 'utf8').replaceAll('%BUILD_ID%', buildId)
    .replace("['%PARTS%']", shell))
}

/** A copy of each beside it, as small as it gets, for browsers that take it (server/src/http/static.ts) */
async function writeSmall () {
  const files = readdirSync(join(outdir, 'assets'), { recursive: true }).filter((f) => /\.(js|css)$/.test(f))
  await Promise.all(files.map(async (f) => {
    const file = join(outdir, 'assets', f)
    writeFileSync(file + '.br', await promisify(brotliCompress)(readFileSync(file)))
  }))
}

if (dev) {
  await (await esbuild.context(options)).watch()
  console.log('\n  Rebuilding dist/ on save. Run the server (npm start) to serve it; reload the page to pick changes up.\n')
} else {
  await esbuild.build(options)
  await writeSmall()
  console.log(`\nBuilt web client to ./${outdir} (build ${buildId})`)
}

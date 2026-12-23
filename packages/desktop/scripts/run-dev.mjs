// Starts the desktop app from source (npm run desktop).
//
// On a Mac, the name in the menu bar and the Dock, and the Dock icon, come from the app bundle,
// not from code. Run from source, that bundle is Electron's own ("Electron", with its icon), so
// this makes a renamed copy, .dev/Broadcastr.app, once per Electron version, and runs that.
// Installed builds are named by electron-builder and don't need this.

import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = 'Broadcastr'
const here = dirname(fileURLToPath(import.meta.url))
const appDir = join(here, '..')
const require = createRequire(import.meta.url)
const electronBin = require('electron') // path to the Electron executable
const args = [appDir, ...process.argv.slice(2)]

function run (cmd, a) {
  const r = spawnSync(cmd, a, { stdio: ['ignore', 'ignore', 'pipe'] })
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')}: ${String(r.stderr || '').trim() || 'failed'}`)
}

/** Builds (or reuses) .dev/Broadcastr.app and returns its executable */
function macBundle () {
  const source = join(dirname(electronBin), '..', '..') // …/Electron.app
  const version = require('electron/package.json').version
  const icon = join(appDir, 'build', 'icon-mac.png')
  const target = join(appDir, '.dev', `${NAME}.app`)
  const stamp = join(appDir, '.dev', 'stamp.json')
  const want = JSON.stringify({ version, name: NAME, icon: existsSync(icon) ? readFileSync(icon).length : 0 })
  const exe = join(target, 'Contents', 'MacOS', 'Electron')
  if (existsSync(exe) && existsSync(stamp) && readFileSync(stamp, 'utf8') === want) return exe

  console.log(`Preparing ${NAME}.app for development (once per Electron version)…`)
  rmSync(join(appDir, '.dev'), { recursive: true, force: true })
  mkdirSync(join(appDir, '.dev'), { recursive: true })
  // ditto keeps the bundle's symlinks and permissions intact
  run('ditto', [source, target])
  const plist = join(target, 'Contents', 'Info.plist')
  run('plutil', ['-replace', 'CFBundleName', '-string', NAME, plist])
  run('plutil', ['-replace', 'CFBundleDisplayName', '-string', NAME, plist])
  run('plutil', ['-replace', 'CFBundleIdentifier', '-string', 'app.broadcastr.desktop.dev', plist])
  // The Dock icon: an .icns made from the app's icon
  if (existsSync(icon)) {
    const set = join(appDir, '.dev', 'icon.iconset')
    mkdirSync(set, { recursive: true })
    for (const s of [16, 32, 128, 256, 512]) {
      run('sips', ['-z', String(s), String(s), icon, '--out', join(set, `icon_${s}x${s}.png`)])
      run('sips', ['-z', String(s * 2), String(s * 2), icon, '--out', join(set, `icon_${s}x${s}@2x.png`)])
    }
    run('iconutil', ['-c', 'icns', set, '-o', join(target, 'Contents', 'Resources', 'electron.icns')])
    rmSync(set, { recursive: true, force: true })
  }
  // Editing the bundle breaks Electron's signature; sign it again for this computer only
  run('codesign', ['--force', '--deep', '--sign', '-', target])
  writeFileSync(stamp, want)
  return exe
}

let bin = electronBin
if (process.platform === 'darwin') {
  try { bin = macBundle() } catch (e) {
    console.warn(
      `Couldn't prepare ${NAME}.app (${e.message}); starting plain Electron instead, so the menu bar will say "Electron".`
    )
    bin = electronBin
  }
}

const child = spawn(bin, args, { stdio: 'inherit', cwd: appDir, env: process.env })
const forward = (sig) => () => { if (!child.killed) child.kill(sig) }
process.on('SIGINT', forward('SIGINT'))
process.on('SIGTERM', forward('SIGTERM'))
child.on('exit', (code, signal) => { process.exit(code ?? (signal ? 1 : 0)) })

// Makes the desktop app's installers for the system it runs on, in release/ (npm run dist:desktop).
//
//   node scripts/dist.mjs [--arch x64,arm64]     (else for this computer's processor)
//
// On a Mac, one run makes both kinds: the updater finds them through one list (latest-mac.yml), which two runs
// would each write for themselves. A Mac build is signed and notarized when there is a certificate for it (CSC_LINK,
// see docs/development.md); without one it is signed for no one in particular, or macOS would call it damaged.

import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUILDER = 'electron-builder@26.18.0'
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const i = process.argv.indexOf('--arch')
const archs = (i > 0 ? process.argv[i + 1] : process.arch).split(',')
if (!archs.every((a) => a === 'x64' || a === 'arm64')) throw new Error('--arch is x64, arm64, or both with a comma')

function run (cmd, args, shell = false) {
  const r = spawnSync(cmd, args, { cwd: desktop, stdio: 'inherit', shell })
  if (r.status !== 0) process.exit(r.status || 1)
}

for (const arch of archs) {
  run(process.execPath, ['../../scripts/ffmpeg.mjs', '--arch', arch, '--out', join('vendor', `ffmpeg-${arch}`)])
}
const unsigned = process.platform === 'darwin' && !process.env.CSC_LINK
run('npx', [
  '--yes', BUILDER, '--publish', 'never', ...archs.map((a) => '--' + a),
  ...(unsigned ? ['-c.mac.identity=-', '-c.mac.hardenedRuntime=false', '-c.mac.notarize=false'] : []),
], process.platform === 'win32') // (npx is a script there; every argument is one of the above)

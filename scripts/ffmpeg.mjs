// Puts the ffmpeg broadcastr ships into vendor/ffmpeg: Jellyfin's build (jellyfin-ffmpeg), a
// pinned version for this computer, checked against its known SHA-256 before anything is unpacked.
// The server, the desktop app and the Docker image all use what lands there, so every install
// plays files the same way. Jellyfin's build has what the stock ffmpeg builds lack: tonemapx (fast
// HDR → SDR), tone mapping on the graphics chip, and the Dolby Vision tools.
//
//   node scripts/ffmpeg.mjs [--out dir] [--platform linux|darwin|win32] [--arch x64|arm64]
//
// Raising the version: take the new release's portable files and their digests from
// gh api repos/jellyfin/jellyfin-ffmpeg/releases/latest --jq '.assets[] | select(.name|test("portable")) |
// .name, .digest'

import { createHash } from 'node:crypto'
import {
  createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, chmodSync, rmSync,
  readdirSync, statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

export const VERSION = '8.1.3-2'
const BASE = `https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v${VERSION}/`
const BUILDS = {
  'linux-x64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_linux64-gpl.tar.xz`,
    sha256: '1df84d04c4322902dba81c290508cdf3d89524d210b9fe03154bea6c4e3bfbb6',
  },
  'linux-arm64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_linuxarm64-gpl.tar.xz`,
    sha256: '6522585818059cc886363fb1dee86ac9b8579fec3b914337fb92974ef9eb9884',
  },
  'darwin-x64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_mac64-gpl.tar.xz`,
    sha256: 'd394180f1155f84857544a48a99869f5741ccc50c5a1f73d2797429a2b326448',
  },
  'darwin-arm64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_macarm64-gpl.tar.xz`,
    sha256: 'd898cc819e7c4e9219d6410ddbdaada0838f14bec6ff89e283639915394cb43f',
  },
  'win32-x64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_win64-clang-gpl.zip`,
    sha256: 'b65dd5011a80b5abec08bd559489cf188217238c8e38b5bf553504c974f5694d',
  },
  'win32-arm64': {
    file: `jellyfin-ffmpeg_${VERSION}_portable_winarm64-clang-gpl.zip`,
    sha256: 'e1e0373cb989440590ce2d124f40988e3165ed338971ae14a97476cd61284785',
  },
}

// The license that comes with it (GPL version 3), checked by its git object id at the same version
const LICENSE = {
  url: `https://raw.githubusercontent.com/jellyfin/jellyfin-ffmpeg/v${VERSION}/COPYING.GPLv3`,
  gitSha1: '94a9ed024d3859793618152ea559a168bbcbb5e2',
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const platform = arg('platform', process.platform)
const arch = arg('arch', process.arch)
const out = resolve(arg('out', join(root, 'vendor', 'ffmpeg')))
const exe = platform === 'win32' ? '.exe' : ''
const build = BUILDS[`${platform}-${arch}`]

function fail (msg) { console.error(msg); process.exit(1) }

if (!build) {
  fail(`There is no bundled ffmpeg for ${platform} ${arch}. Install ffmpeg yourself; broadcastr finds it on the PATH.`)
}

// Already there, and the same version: nothing to do
const stamp = join(out, 'VERSION')
if (
  existsSync(stamp)
  && readFileSync(stamp, 'utf8').trim() === `${VERSION} ${platform}-${arch}`
  && existsSync(join(out, 'ffmpeg' + exe))
) {
  console.log(`ffmpeg ${VERSION} (${platform}-${arch}) is already in ${out}`)
  process.exit(0)
}

const work = join(tmpdir(), `broadcastr-ffmpeg-${process.pid}`)
mkdirSync(work, { recursive: true })
try {
  const archive = join(work, build.file)
  console.log(`downloading ${build.file}…`)
  const res = await fetch(BASE + build.file)
  if (!res.ok || !res.body) fail(`Could not download ${BASE + build.file}: HTTP ${res.status}`)
  const hash = createHash('sha256')
  const file = createWriteStream(archive)
  await pipeline(
    Readable.fromWeb(res.body),
    async function * (chunks) { for await (const c of chunks) { hash.update(c); yield c } },
    file
  )
  const got = hash.digest('hex')
  if (got !== build.sha256) {
    fail(`${build.file} is not the file expected (SHA-256 ${got}, expected ${build.sha256}). Nothing was installed.`)
  }

  const lic = await fetch(LICENSE.url)
  const text = lic.ok ? Buffer.from(await lic.arrayBuffer()) : Buffer.alloc(0)
  const blob = createHash('sha1').update(`blob ${text.length}\0`).update(text).digest('hex')
  if (blob !== LICENSE.gitSha1) {
    fail(`Could not get ffmpeg's license text from ${LICENSE.url} as expected. Nothing was installed.`)
  }

  // tar unpacks .tar.xz everywhere, and .zip as well on Windows (its bsdtar); arguments, never a shell
  // (Windows' own by its full path: Git's shell puts another tar first, which knows no .zip)
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  const unpacked = join(work, 'x')
  mkdirSync(unpacked)
  const r = spawnSync(tar, ['-xf', archive, '-C', unpacked], { stdio: 'inherit', windowsHide: true })
  if (r.status !== 0) fail(`Could not unpack ${build.file} (tar ${r.error?.message ?? 'exited ' + r.status}).`)

  // The two programs, wherever in the archive they are
  const find = (dir, name) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e)
      if (statSync(p).isDirectory()) { const f = find(p, name); if (f) return f } else if (e === name) return p
    }
    return undefined
  }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const name of ['ffmpeg', 'ffprobe']) {
    const src = find(unpacked, name + exe)
    if (!src) fail(`${build.file} has no ${name + exe} in it.`)
    copyFileSync(src, join(out, name + exe))
    if (!exe) chmodSync(join(out, name + exe), 0o755)
  }
  writeFileSync(join(out, 'COPYING.GPLv3'), text)
  writeFileSync(join(out, 'README.txt'), [
    `ffmpeg and ffprobe ${VERSION} from Jellyfin (jellyfin-ffmpeg), unchanged.`,
    'License: GPL version 3 or later (COPYING.GPLv3), as built by Jellyfin. The source, with the changes Jellyfin',
    `made to FFmpeg, is at https://github.com/jellyfin/jellyfin-ffmpeg/tree/v${VERSION}`,
    '',
  ].join('\n'))
  writeFileSync(stamp, `${VERSION} ${platform}-${arch}\n`)
  console.log(`ffmpeg ${VERSION} (${platform}-${arch}) → ${out}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}

// Pictures made no larger than they are shown (src/http/shrink.ts), and what is never given to ffmpeg.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'bcr-pictures-'))
let lib
const draw = (size, args, color = 'testsrc2') => {
  const r = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `${color}=size=${size}`,
      '-frames:v',
      '1',
      ...args,
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { maxBuffer: 1 << 28 }
  )
  assert.equal(r.status, 0, String(r.stderr))
  return r.stdout
}
const jpeg = (size) => draw(size, ['-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p'])
const png = (size, format) => draw(size, ['-c:v', 'png', '-pix_fmt', format])

before(async () => {
  const outfile = join(dir, 'shrink.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/http/shrink.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
  })
  lib = await import(pathToFileURL(outfile))
})
after(() => rmSync(dir, { recursive: true, force: true }))

test('a picture is known by its own first bytes', () => {
  assert.deepEqual(lib.measure(jpeg('2000x3000')), { kind: 'jpeg', width: 2000, height: 3000, clear: false })
  assert.deepEqual(lib.measure(png('900x300', 'rgb24')), { kind: 'png', width: 900, height: 300, clear: false })
  assert.equal(lib.measure(png('900x300', 'rgba')).clear, true, 'it may be see-through')
  for (const other of [
    '#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'GIF89a', '',
  ]) {
    assert.equal(lib.measure(Buffer.from(other)), null)
  }
  // Cut short, at every length: never an exception
  const whole = jpeg('640x480')
  for (let n = 0; n < 700; n += 7) lib.measure(whole.subarray(0, n))
})

test('a photo that says it must be turned is left alone', () => {
  const plain = jpeg('2000x1000')
  const exif = Buffer.concat([
    Buffer.from([0xff, 0xe1, 0, 34]),
    Buffer.from('Exif\0\0'),
    Buffer.from('MM\0*'),
    Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]),
  ])
  assert.equal(lib.measure(Buffer.concat([plain.subarray(0, 2), exif, plain.subarray(2)])), null)
})

test('large ones come back at the width asked for, small ones as they are', async () => {
  const s = new lib.Shrinker(dir)
  const poster = jpeg('2000x3000')
  const small = await s.shrink('poster', 320, async () => poster)
  assert.equal(small.type, 'image/jpeg')
  const { readFileSync } = await import('node:fs')
  const made = lib.measure(readFileSync(small.file))
  assert.deepEqual([made.width, made.height], [320, 480])
  assert.ok(readFileSync(small.file).length < poster.length / 4)

  const logo = await s.shrink('logo', 160, async () => png('1200x600', 'rgba'))
  assert.equal(logo.type, 'image/png', 'see-through stays see-through')
  assert.equal(await s.shrink('tiny', 320, async () => jpeg('342x513')), null)
  assert.equal(await s.shrink('list', 320, async () => Buffer.from('#EXTM3U\nfile:///etc/passwd')), null)
  assert.equal(
    await s.shrink('broken', 320, async () =>
      jpeg('2000x3000').subarray(0, 900)).then((r) => r === null || r.type === 'image/jpeg'),
    true, 'a damaged one never throws'
  )
})

test('asked for many times at once, it is made once, and then comes from the cache', async () => {
  const s = new lib.Shrinker(dir)
  const poster = jpeg('1500x2250')
  let read = 0
  const all = await Promise.all(Array.from({ length: 12 }, () =>
    s.shrink('shared', 480, async () => { read++; return poster })))
  assert.equal(read, 1)
  assert.equal(new Set(all.map((r) => r.file)).size, 1)
  assert.deepEqual(s.ready('shared', 480), all[0])
  assert.equal(readdirSync(dir).some((f) => f.endsWith('.part')), false)
})

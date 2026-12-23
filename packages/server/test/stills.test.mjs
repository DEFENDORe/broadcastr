// The pictures shown while looking for a place (src/stream/stills.ts): the right moment, from a file
// and from a transport stream, and no work for a pointer that has moved on.
//   npm test   (needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const never = new AbortController().signal
const film = () => join(dir, 'film.mp4')
const rec = () => join(dir, 'rec.ts')
let dir, lib

/** The colour a picture is, mostly: r, g or b */
function colour (jpeg) {
  const r = spawnSync(
    'ffmpeg',
    ['-loglevel', 'error', '-i', 'pipe:0', '-vf', 'scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1'],
    { input: jpeg }
  )
  return 'rgb'[[...r.stdout].indexOf(Math.max(...r.stdout))]
}
const at = (stills, t) => stills.get('film' + t, () => ({ input: film(), at: t }), never)

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-stills-'))
  // Twenty seconds each of red, green and blue
  const input = ['0xff0000', '0x00ff00', '0x0000ff'].flatMap((c) => [
    '-f',
    'lavfi',
    '-i',
    `color=${c}:size=640x360:rate=25:duration=20`,
  ])
  const r = spawnSync('ffmpeg', [
    '-loglevel',
    'error',
    ...input,
    '-filter_complex',
    '[0][1][2]concat=n=3',
    '-c:v',
    'libx264',
    '-g',
    '50',
    '-pix_fmt',
    'yuv420p',
    film(),
  ])
  assert.equal(r.status, 0, String(r.stderr))
  spawnSync('ffmpeg', ['-loglevel', 'error', '-i', film(), '-c', 'copy', '-muxrate', '1M', rec()])
  const outfile = join(dir, 'stills.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/stream/stills.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
  })
  lib = await import(pathToFileURL(outfile))
})
after(() => dir && rmSync(dir, { recursive: true, force: true }))

test('the picture is the one of that moment', { skip }, async () => {
  const stills = new lib.Stills()
  const seen = []
  for (const t of [10, 30, 50]) seen.push(colour(await at(stills, t)))
  assert.deepEqual(seen, ['r', 'g', 'b'])
})

test('from a recording too, by how far into it the moment is', { skip }, async () => {
  const stills = new lib.Stills()
  const seen = []
  for (const part of [0.15, 0.5, 0.85]) {
    seen.push(colour(await stills.get('rec' + part, () => lib.recordingAt(rec(), part), never)))
  }
  assert.deepEqual(seen, ['r', 'g', 'b'])
})

test('what is no film, or not there, has none; past the end neither', { skip }, async () => {
  const stills = new lib.Stills()
  writeFileSync(join(dir, 'text.mp4'), 'not a film')
  for (const input of [join(dir, 'text.mp4'), join(dir, 'gone.mp4')]) {
    assert.equal(await stills.get(input, () => ({ input, at: 1 }), never), null)
  }
  assert.equal(await stills.get('gone', () => lib.recordingAt(join(dir, 'gone.ts'), 0.5), never), null)
})

test(
  'asked twice it is made once; the newest wish goes first, and one nobody waits for is never made',
  { skip },
  async () => {
    const stills = new lib.Stills()
    const made = []
    const ask = (key, signal = never) =>
      stills.get(
        key,
        async () => {
          made.push(key)
          await new Promise((r) => setTimeout(r, 60))
          return { input: film(), at: 1 }
        },
        signal
      )
    const left = new AbortController()
    const all = [ask('a'), ask('b'), ask('old'), ask('left', left.signal), ask('new')]
    await new Promise((r) => setTimeout(r, 5))
    all.push(ask('a'))
    left.abort()
    const got = await Promise.all(all)
    assert.deepEqual(made, ['a', 'b', 'new', 'old'])
    assert.equal(got[3], null)
    assert.ok(got[0] && got[0] === got[5])
    await ask('a')
    assert.equal(made.length, 4, 'kept')
  }
)

// The words for a picture and its sound in the player's info bar (src/player/pictureTags.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/pictureTags.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { pictureTags } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
const of = (width, height, media = null) => pictureTags({ width, height, media })

test('a picture goes by the name people know', () => {
  assert.deepEqual(of(1920, 1080), ['1080p'])
  assert.deepEqual(of(1440, 1080), ['1080p'], 'squeezed, as many channels send it')
  assert.deepEqual(of(1920, 1072), ['1080p'])
  assert.deepEqual(of(3840, 2160), ['4K'])
  assert.deepEqual(of(1280, 720), ['720p'])
  assert.deepEqual(of(720, 576), ['576p'])
  assert.deepEqual(of(640, 360), ['360p'])
})

test('a wide film is as good as its width says', () => {
  assert.deepEqual(of(1920, 800), ['1080p'])
  assert.deepEqual(of(3840, 1600), ['4K'])
})

test('many pictures a second and surround sound are worth a word, the usual is not', () => {
  assert.deepEqual(of(1280, 720, { fps: 59.94, audioChannels: 2 }), ['720p', '60 fps'])
  assert.deepEqual(of(1920, 1080, { fps: 25, audioChannels: 6 }), ['1080p', '5.1'])
  assert.deepEqual(of(0, 0, { fps: 0 }), [], 'nothing is known yet')
})

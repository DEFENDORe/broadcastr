// The sounds a controller makes (src/input/tones.ts): short, quiet, and without a crack at either end.

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/tones.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { tone, TONES } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))
const loudest = (samples) => samples.reduce((top, v) => Math.max(top, Math.abs(v)), 0)

for (const cue of Object.keys(TONES)) {
  test(`${cue}: short, quiet and clean`, () => {
    for (const rate of [44100, 48000]) {
      const samples = tone(cue, rate)
      assert.ok(samples.length / rate <= 0.12, 'over before the next press')
      const top = loudest(samples)
      assert.ok(top > 0.02 && top < 0.2, `heard, but well under what is playing (${top.toFixed(3)})`)
      assert.ok(samples.every(Number.isFinite))
      assert.equal(samples[0], 0)
      assert.equal(Math.abs(samples[samples.length - 1]), 0)
    }
  })
}

test('moving is the quietest of them', () => {
  const level = (cue) => loudest(tone(cue, 48000))
  for (const other of ['select', 'back', 'edge']) assert.ok(level('move') < level(other), other)
})

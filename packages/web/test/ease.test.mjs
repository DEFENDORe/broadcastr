// How a list glides to where it is going (src/input/ease.ts, used by src/input/glide.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/ease.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
})
const { partOfWay } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))

test('a frame that began before the press doesn\'t send the list backwards', () => {
  // (a slow device: the press is handled 40 ms into the frame, whose time is when it began)
  assert.equal(partOfWay(-40), 0)
  assert.equal(partOfWay(-5000), 0)
  assert.equal(partOfWay(0), 0)
})

test('a list gets there, quickly, and never beyond', () => {
  for (const ms of [8, 16, 33, 100, 1000]) {
    let at = 0
    let last = -1
    let took = 0
    while (100 - at > 0.6) {
      at += (100 - at) * partOfWay(ms)
      assert.ok(at > last && at <= 100)
      last = at
      assert.ok(++took * Math.min(ms, 50) < 500, `${ms} ms a frame`)
    }
  }
})

test('one long frame is no jump', () => {
  assert.equal(partOfWay(2000), partOfWay(50))
  assert.ok(partOfWay(2000) < 0.6)
})

// The texts of the programmes the guide's left edge runs through (src/guide/inSight.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/guide/inSight.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { fitTexts } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

/** A programme's box, as far as fitTexts looks at it; `set` counts how often its text was given a width */
function box (left, width) {
  let seen = ''
  const it = { set: 0, sliver: false, seen: () => seen }
  it.style = { left: left + 'px', width: width + 'px' }
  it.firstElementChild = {
    style: { getPropertyValue: () => seen, setProperty: (_, v) => { seen = v; it.set++ } },
    toggleAttribute: (_, on) => { it.sliver = on },
  }
  return it
}

test('a text gets the width that still shows of its programme', () => {
  const boxes = [box(1000, 560), box(1400, 160), box(900, 320)]
  fitTexts(boxes, 1477)
  assert.deepEqual(boxes.map((b) => b.seen()), ['83px', '83px', '0px'])
})

test('a programme that shows from its beginning keeps all its width, also after it was cut', () => {
  const it = box(1000, 560)
  fitTexts([it], 1200)
  assert.equal(it.seen(), '360px')
  fitTexts([it], 1000)
  assert.equal(it.seen(), '')
})

test('nothing is touched when nothing changed', () => {
  const it = box(1000, 560)
  for (let i = 0; i < 3; i++) fitTexts([it], 1200)
  assert.equal(it.set, 1)
})

test('what is left of a programme says nothing where there is no room for a letter', () => {
  const it = box(1000, 560)
  for (const [edge, sliver] of [[1200, false], [1540, true], [1520, false], [1000, false]]) {
    fitTexts([it], edge)
    assert.equal(it.sliver, sliver, `at ${edge}`)
  }
})

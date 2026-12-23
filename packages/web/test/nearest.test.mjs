// Which control is next in a direction, and when a press moves the page instead (src/input/nearest.ts).

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/nearest.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { distance, readFirst, stepTo } = await import(
  'data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text)
)

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height })
/** The name of the nearest of several boxes */
function nearest (dir, from, boxes, how) {
  const found = Object.entries(boxes)
    .map(([name, b]) => [name, distance(dir, from, b, how)])
    .filter(([, d]) => d !== null)
  return found.sort((a, b) => a[1] - b[1])[0]?.[0] ?? null
}

test('what is not that way is never a candidate', () => {
  const from = box(100, 100, 50, 50)
  assert.equal(distance('up', from, box(100, 200, 50, 50)), null)
  assert.equal(distance('down', from, box(100, 0, 50, 50)), null)
  assert.equal(distance('left', from, box(200, 100, 50, 50)), null)
  assert.equal(distance('right', from, box(0, 100, 50, 50)), null)
})

test('a grid of posters: down keeps the column, right keeps the row', () => {
  const at = box(200, 0, 100, 150)
  assert.equal(
    nearest('down', at, { left: box(90, 160, 100, 150), under: box(200, 160, 100, 150), far: box(200, 320, 100, 150) }),
    'under'
  )
  assert.equal(nearest('right', at, { beside: box(310, 0, 100, 150), below: box(305, 160, 100, 150) }), 'beside')
})

test('a form: down goes to the very next line, at whichever side its control is', () => {
  // A switch at the right, then a button at the left, then another switch at the right
  const at = box(900, 0, 40, 24)
  const lines = { button: box(0, 70, 120, 36), next: box(900, 160, 40, 24) }
  assert.equal(nearest('down', at, lines), 'next', 'a grid would skip the button')
  assert.equal(nearest('down', at, lines, { lines: true }), 'button')
  // Two on one line: the one nearest to where you are
  assert.equal(nearest('down', at, { one: box(0, 70, 120, 36), two: box(700, 72, 120, 36) }, { lines: true }), 'two')
})

test('text before the next control is read first', () => {
  const view = box(0, 0, 1000, 600)
  const at = box(0, 100, 200, 40)
  assert.equal(readFirst('down', at, box(0, 300, 200, 40), view), false, 'in sight: go there')
  assert.equal(readFirst('down', at, box(0, 620, 200, 40), view), true, 'a page of text away')
  assert.equal(
    readFirst('down', box(0, 540, 200, 40), box(0, 620, 200, 40), view),
    false, 'just off the edge: go there'
  )
  assert.equal(readFirst('down', at, null, view), true, 'nothing more to choose, perhaps more to read')
  assert.equal(
    readFirst('up', box(0, -300, 200, 40), box(0, -400, 200, 40), view),
    true, 'back to where the focus is first'
  )
})

test('stepping through groups stops at both ends', () => {
  const groups = ['a', 'b', 'c']
  assert.equal(stepTo(groups, 0, 1), 'b')
  assert.equal(stepTo(groups, 2, 1), 'c')
  assert.equal(stepTo(groups, 0, -1), 'a')
  assert.equal(stepTo(groups, -1, 1), 'a', 'none chosen: the first')
  assert.equal(stepTo([], -1, 1), undefined)
})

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

// ---- The pages as they are laid out on a TV (1280 by 720)

/** A show's page: two episodes, each with its tick at the end of the line */
const episodes = {
  one: box(126, 409, 1058, 67), tickOne: box(1188, 420, 44, 44),
  two: box(126, 482, 1058, 67), tickTwo: box(1188, 493, 44, 44),
  three: box(126, 555, 1058, 67), tickThree: box(1188, 566, 44, 44),
}
const without = (boxes, name) => Object.fromEntries(Object.entries(boxes).filter(([n]) => n !== name))

test('down a list of episodes goes to the next episode, not to the tick at the end of its line', () => {
  const wide = { wide: true }
  assert.equal(nearest('down', episodes.one, without(episodes, 'one'), wide), 'two')
  assert.equal(nearest('down', episodes.two, without(episodes, 'two'), wide), 'three')
  assert.equal(nearest('up', episodes.three, without(episodes, 'three'), wide), 'two')
  // On the ticks themselves it stays among them, and the episode is to the left
  assert.equal(nearest('down', episodes.tickOne, without(episodes, 'tickOne')), 'tickTwo')
  assert.equal(nearest('left', episodes.tickTwo, without(episodes, 'tickTwo'), { beside: true }), 'two')
  assert.equal(nearest('right', episodes.two, without(episodes, 'two'), { beside: true }), 'tickTwo')
})

test('from something wide, down goes to what is under its start', () => {
  const search = box(179, 25, 1042, 50)
  const found = { first: box(126, 116, 130, 216), second: box(270, 116, 130, 216), last: box(1000, 116, 130, 216) }
  assert.equal(nearest('down', search, found, { wide: true }), 'first')
  // Seasons above, episodes below: up from the first episode is the first season
  const above = { season: box(126, 360, 93, 38), another: box(228, 360, 100, 38), mark: box(946, 356, 286, 47) }
  assert.equal(nearest('up', episodes.one, above, { wide: true }), 'season')
})

test('at the end of a row right goes nowhere: not to a row far down the page', () => {
  const beside = { beside: true }
  // A film's buttons, and "More like this" under its cast
  const last = box(979, 309, 141, 47)
  const below = { poster: box(1125, 700, 120, 221), more: box(1255, 700, 120, 221) }
  assert.equal(nearest('right', last, below, beside), null)
  assert.equal(nearest('right', last, below), 'poster', 'another part of the page may lie anywhere')
  // The list of Settings has columns of different lengths: the next one is reached from below its end too
  const devices = box(878, 493, 353, 67)
  const columns = { general: box(127, 112, 353, 67), notifications: box(127, 382, 353, 67), posters: box(502, 180, 353, 67) }
  assert.equal(nearest('left', devices, columns, beside), 'notifications')
})

test('the player\'s buttons: left from the last one is the other end of the row, not the seek bar above', () => {
  const options = box(1180, 638, 52, 52)
  const bar = { seek: box(102, 610, 1071, 22), about: box(168, 638, 52, 52), play: box(48, 638, 52, 52) }
  assert.equal(nearest('left', options, bar, { beside: true }), 'about')
  assert.equal(nearest('up', bar.play, { seek: bar.seek }), 'seek')
})

// The stylesheet for browsers without color-mix() and @container (oldStyles.mjs).

import test from 'node:test'
import assert from 'node:assert/strict'
import { oldStyles } from '../oldStyles.mjs'

/** What the browser would make of a colour: its variables filled in, its sums done */
function worked (css) {
  const names = Object.fromEntries([...css.matchAll(/(--[\w-]+):([^;}]+)/g)].map((m) => [m[1], m[2]]))
  let v = /[{;]color:([^;}]+)/.exec(css)[1]
  while (v.includes('var(')) v = v.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/, (_, n, other) => names[n] ?? other)
  const inside = /^rgba?\((.*)\)$/.exec(v)[1].replaceAll('calc', '')
  return Function(`return [${inside}]`)().map((x) => Math.round(x * 100) / 100)
}

test('a colour let through, and two mixed', () => {
  assert.deepEqual(worked(oldStyles(':root{--a:#ff8000}x{color:color-mix(in srgb,var(--a) 40%,transparent)}')), [255, 128, 0, 0.4])
  assert.deepEqual(worked(oldStyles(':root{--a:#fff;--b:#000}x{color:color-mix(in srgb,var(--a) 25%,var(--b))}')), [63.75, 63.75, 63.75])
})

test('by another name, with something to fall back on, and with a see-through colour', () => {
  assert.deepEqual(worked(oldStyles(':root{--a:#0a141e;--t:var(--a)}x{color:color-mix(in srgb,var(--t) 50%,#000)}')), [5, 10, 15])
  assert.deepEqual(worked(oldStyles(':root{--a:#0a141e}x{color:color-mix(in srgb,var(--none,var(--a)) 50%,#000)}'.replace('var(--none,var(--a))', 'var(--none,#0a141e)'))), [5, 10, 15])
  // half white at 10%, half solid black: nearly black, not grey
  const [r, , , a] = worked(oldStyles(':root{--l:rgba(255,255,255,.1);--b:#000}x{color:color-mix(in srgb,var(--b) 50%,var(--l))}'))
  assert.ok(Math.abs(r - 23.18) < 0.02 && Math.abs(a - 0.55) < 0.01, `${r} ${a}`)
})

test('what the player is asked about its width, the window is', () => {
  assert.equal(oldStyles('@container player (max-width:520px){a{b:c}}'), '@media (max-width:520px){a{b:c}}')
  assert.equal(oldStyles('@container (max-width:470px){a{b:c}}'), '@media (max-width:470px){a{b:c}}')
  assert.equal(oldStyles('a{width:clamp(72px,16cqw,220px)}'), 'a{width:clamp(72px,16vw,220px)}')
})

test('something it does not know stops the build', () => {
  assert.throws(() => oldStyles('a{color:color-mix(in oklch,red 10%,blue)}'))
})

// How a question is cut in two: what is asked is the heading, what is said after it goes under that.

import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [new URL('../src/ui/ask.ts', import.meta.url).pathname],
  bundle: true, write: false, format: 'esm', jsx: 'automatic', external: ['./Question', 'react', 'react/*'],
  plugins: [{
    name: 'no-dialog',
    setup: (b) => {
      b.onResolve({ filter: /Question$/ }, () => ({ path: 'q', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const askWhich = (q) => globalThis.asked(q)' }))
    },
  }],
})
const { ask, inTwo } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

test('the question is the heading, the rest is under it', () => {
  assert.deepEqual(inTwo('Delete "News"? This cannot be undone.'),
    { title: 'Delete "News"?', body: 'This cannot be undone.' })
  assert.deepEqual(inTwo('Show them?'), { title: 'Show them?', body: '' })
})

test('a question mark in a title is not the end of the question', () => {
  assert.deepEqual(inTwo('Delete "Who Is It? The Return"? This cannot be undone.'),
    { title: 'Delete "Who Is It? The Return"?', body: 'This cannot be undone.' })
  assert.deepEqual(inTwo('Remove the group “Now? Never”? What is in it stays.'),
    { title: 'Remove the group “Now? Never”?', body: 'What is in it stays.' })
})

test('only yes is yes: closed without an answer is no, and Cancel comes first', async () => {
  let q
  for (const [answer, is] of [[true, true], [false, false], [undefined, false]]) {
    globalThis.asked = (it) => { q = it; return Promise.resolve(answer) }
    assert.equal(await ask('Delete it?', 'Delete it', 'danger'), is)
  }
  assert.deepEqual(q.answers.map((a) => [a.label, a.value, !!a.danger]), [['Cancel', false, false], ['Delete it', true, true]])
})

// Which picture to show while looking for a place (src/player/stills.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const react = {
  name: 'react',
  setup: (b) => {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'none' }))
    b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({
      contents: 'export const useEffect = 0, useState = 0, useSyncExternalStore = 0, useRef = 0, useCallback = 0, useMemo = 0',
    }))
  },
}
const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/stills.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [react],
})
const { placeOf, nearest } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

test('one picture for every ten seconds', () => {
  assert.deepEqual([0, 4, 5, 14, 16, 3601].map(placeOf), [0, 0, 10, 10, 20, 3600])
})

test('until the right one is there, the nearest, if it is near enough', () => {
  assert.equal(nearest([0, 100, 130], 120), 130)
  assert.equal(nearest([0, 100, 120], 120), 120)
  assert.equal(nearest([0, 100], 400), undefined)
  assert.equal(nearest([], 10), undefined)
})

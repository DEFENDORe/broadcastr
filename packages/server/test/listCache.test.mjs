// Lists that are kept once they were made (src/data/listCache.ts): only so many of them, however little is in each.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-lists-'))
const out = join(dir, 'listCache.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/data/listCache.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { ListCache } = await import(pathToFileURL(out).href)
rmSync(dir, { recursive: true, force: true })

/** A cache, and how often each list had to be made */
function counted (most) {
  const cache = new ListCache(most)
  const made = new Map()
  const get = (key, list = []) => cache.get(key, () => { made.set(key, (made.get(key) ?? 0) + 1); return list })
  return { get, made: (key) => made.get(key) ?? 0 }
}

test('a list is made once, and again when there is too much to keep', async () => {
  const { get, made } = counted(10)
  const six = [1, 2, 3, 4, 5, 6]
  assert.deepEqual(await get('a', six), six)
  await get('a', six)
  assert.equal(made('a'), 1)
  // Twelve are more than ten: the older one goes
  await get('b', six)
  await get('b', six)
  await get('a', six)
  assert.deepEqual([made('a'), made('b')], [2, 1])
})

test('lists with nothing in them do not pile up', async () => {
  // (a group there isn't, under any name: every one of them was kept for good, as together they came to nothing)
  const { get, made } = counted(400_000)
  for (let i = 0; i < 5000; i++) await get('none ' + i)
  await get('none 4999')
  assert.equal(made('none 4999'), 1, 'the last ones are kept')
  await get('none 0')
  assert.equal(made('none 0'), 2, 'the first ones are not')
})

test('a list that could not be made is asked for again', async () => {
  const cache = new ListCache(10)
  let tries = 0
  const get = () => cache.get('a', () => { if (!tries++) throw new Error('not now'); return [1] })
  await assert.rejects(get(), /not now/)
  assert.deepEqual(await get(), [1])
})

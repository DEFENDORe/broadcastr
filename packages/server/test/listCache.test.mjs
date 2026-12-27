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

test('a list made of newer data takes the place of the last one, and nothing else goes', async () => {
  // (each import left another copy of every list: 57 MB of them after half an hour of imports)
  const cache = new ListCache(400_000, (key) => { const [what, , who] = JSON.parse(key); return what + who })
  const made = []
  const get = (what, v, who) => {
    const key = JSON.stringify([what, v, who])
    return cache.get(key, () => { made.push(key); return Array(1000).fill(key) })
  }
  const all = (v) => Promise.all(['films', 'shows'].flatMap((what) => ['', 'kids'].map((who) => get(what, v, who))))
  for (let v = 1; v <= 50; v++) { await all(v); await all(v) }
  assert.equal(made.length, 200, 'each is made once for each version, as before')
  assert.equal(cache.map.size, 4, 'and only the last of each is kept')
  assert.equal(cache.newest.size, 4)
  // One that is still being made when a newer is asked for: whoever waits for it gets it, and it isn't kept
  let done
  const slow = cache.get('["films",51,""]', () => new Promise((resolve) => { done = resolve }))
  const next = await get('films', 52, '')
  done([51])
  assert.deepEqual(await slow, [51])
  assert.equal(next[0], '["films",52,""]')
  const before = made.length
  await get('films', 52, '')
  assert.equal(made.length, before)
  assert.equal(cache.map.size, 4)
})

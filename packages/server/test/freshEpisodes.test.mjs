// When an Xtream show's episodes are fetched again for other apps, and how the provider is spared
// (src/api/freshEpisodes.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-episodes-')), 'fresh.mjs')
buildSync({
  entryPoints: [join(src, 'api/freshEpisodes.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { FreshEpisodes } = await import(pathToFileURL(out).href)

const HOUR = 3600_000
const now = Date.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const show = (id, added) => ({ id, sourceId: 'p', added })

test('asked for when there are none, or when the show has changed since', async () => {
  const asks = async (x, have, loaded) => {
    let n = 0
    await new FreshEpisodes().ready(x, have, loaded, async () => { n++ })
    return n
  }
  assert.equal(await asks(show('a', now - 9 * HOUR), false), 1, 'none yet')
  assert.equal(await asks(show('a', now - 9 * HOUR), true, now - HOUR), 0, 'nothing new since')
  assert.equal(await asks(show('a', now - HOUR), true, now - 9 * HOUR), 1, 'changed since')
  assert.equal(await asks(show('a', now - HOUR), true), 1, 'nobody knows when they were fetched')
  assert.equal(await asks(show('a'), true, now - 9 * HOUR), 0, 'the provider gives no date: once a day')
  assert.equal(await asks(show('a'), true, now - 25 * HOUR), 1)
})

test('a provider whose clock is ahead is not asked over and over', async () => {
  const fresh = new FreshEpisodes()
  let n = 0
  for (let i = 0; i < 3; i++) await fresh.ready(show('a', now + 5 * HOUR), true, now, async () => { n++ })
  assert.equal(n, 1)
  await fresh.ready(show('a', now + 6 * HOUR), true, now, async () => { n++ })
  assert.equal(n, 2, 'changed again')
})

test('one at a time, and once for everybody who asks about the same show', async () => {
  const fresh = new FreshEpisodes()
  let at = 0, most = 0, n = 0
  const load = async () => { n++; most = Math.max(most, ++at); await sleep(30); at-- }
  await Promise.all(['a', 'a', 'b', 'a', 'c'].map((id) => fresh.ready(show(id), false, undefined, load)))
  assert.deepEqual([n, most], [3, 1])
})

test('after a failure it is left alone, and what waited in line is not tried either', async () => {
  const fresh = new FreshEpisodes()
  let n = 0
  const fails = async () => { n++; throw new Error('no') }
  await Promise.all(['a', 'b', 'c'].map((id) => fresh.ready(show(id, now), true, now - HOUR, fails)))
  await fresh.ready(show('d', now), true, now - HOUR, fails)
  await fresh.ready(show('e'), false, undefined, fails)
  assert.equal(n, 1)
})

test('one that takes long answers with what is there', async () => {
  const fresh = new FreshEpisodes(40, 40)
  let done = false
  const before = Date.now()
  await fresh.ready(show('a', now), true, now - HOUR, async () => { await sleep(300); done = true })
  assert.ok(!done && Date.now() - before < 250)
})

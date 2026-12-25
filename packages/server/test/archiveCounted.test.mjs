// How long a provider counts a programme from its archive after it ended (stream/archiveCounted.ts): what the log
// is told, and what it is spared.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-counted-')), 'counted.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/stream/archiveCounted.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { archiveEnded } = await import(pathToFileURL(out).href)

// Its timers don't keep a server that is stopping; Node 22 ends a test that waits for nothing else
const awake = setInterval(() => {}, 1000)
after(() => clearInterval(awake))

// (far enough apart that a timer late by tens of milliseconds, with every test running at once, changes nothing)
const LOOKS = [80, 240, 400, 560]
/** A provider that counts the stream for `ms` after it ended; ours is open again after `again` */
const watch = async (key, ms, again = Infinity) => {
  const began = Date.now()
  const lines = []
  let asked = 0
  await archiveEnded(key, {
    counted: async () => { asked++; return { active: Date.now() - began < ms ? 1 : 0, most: 1 } },
    inUse: () => (Date.now() - began >= again ? 1 : 0),
    log: (l) => lines.push(l),
    asked: ' (210 minutes)',
    open: 11_000,
    looks: LOOKS,
  })
  return { lines, asked }
}

test('let go of at once: nothing is said, and it is asked once', async () => {
  assert.deepEqual(await watch('a', 0), { lines: [], asked: 1 })
})

test('counted for a while: said once, with what it was', async () => {
  const { lines, asked } = await watch('b', 320)
  assert.equal(asked, 3)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /went on counting a programme from its archive \(210 minutes\) that had been open for 11 s/)
})

test('counted to the end of the looks: said so', async () => {
  const { lines, asked } = await watch('c', 10_000)
  assert.equal(asked, LOOKS.length)
  assert.match(lines[0], /is still counting/)
})

test('something else plays there meanwhile: it is asked no more, and said that it still counted', async () => {
  const { lines, asked } = await watch('d', 10_000, 320)
  assert.equal(asked, 2)
  assert.match(lines[0], /was still counting .* when the next stream was asked for/)
})

test('the next one that ends on the login takes over', async () => {
  const first = watch('e', 10_000)
  const second = watch('e', 0)
  assert.deepEqual((await first).lines, [])
  assert.deepEqual((await second).lines, [])
})

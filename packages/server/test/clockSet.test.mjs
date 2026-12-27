// The computer's clock is put back an hour while the server runs (it began wrong, and was put right), or the computer
// sleeps for one (src/net/passed.ts): what is told by how long ago it was goes on as if nothing had happened.
import { test, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-clock-'))
const out = join(dir, 'clock.mjs')
buildSync({
  stdin: {
    contents: `export { ConnectionLimiter } from './net/limiter'
      export { passed, passedAt } from './net/passed'
      export { Tuner } from './stream/tuner'
      export { HlsSessions } from './stream/hls'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { ConnectionLimiter, passed, passedAt, Tuner, HlsSessions } = await import(pathToFileURL(out).href)
const HOUR = 3600_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = Date.now
/** The clock is off by this much from now on, until the test is over */
const setClock = (by) => { Date.now = () => now() + by }
after(() => { Date.now = now; rmSync(dir, { recursive: true, force: true }) })

test('what has passed never goes back, and a sleep counts', async () => {
  const began = passed()
  setClock(-HOUR)
  await sleep(20)
  const back = passed() - began
  assert.ok(back >= 15 && back < 1000, `put back an hour: ${back} ms`)
  const slept = passed()
  setClock(0)
  assert.ok(Math.abs(passed() - slept - HOUR) < 1000, 'and an hour slept is an hour')
  assert.ok(Math.abs(passed() - passedAt(Date.now() - 5000) - 5000) < 50)
  // (asked again and again it adds up to the time there was, whatever the clock's rounding)
  const from = passed(), real = performance.now()
  while (performance.now() - real < 30) passed()
  assert.ok(Math.abs(passed() - from - (performance.now() - real)) < 5)
})

test("the clock is put back: the provider's stream that just ended is there for the next channel", async () => {
  const limiter = new ConnectionLimiter(() => [1])
  const slot = await limiter.acquire('s', 'one', { kind: 'live' })
  slot.release()
  setClock(-HOUR)
  const began = performance.now()
  const next = await limiter.acquire('s', 'two', { kind: 'live' })
  assert.ok(performance.now() - began < 2000, 'after the usual pause')
  next.release()
  assert.ok(limiter.quietFor('s') >= 0)
  // (and the pause a film needs is no longer than it was, though who asked noted the times by that clock)
  const film = await limiter.acquire('s', 'film', { kind: 'vod', soon: true })
  film.refused(1, 458, Date.now() - 10, Date.now())
  assert.ok(film.rest() <= 1000, `${film.rest()} ms`)
  film.release()
  setClock(0)
})

test('a provider that was full before the computer slept is asked again at once', async () => {
  const limiter = new ConnectionLimiter(() => [1])
  for (let n = 0; n < 5; n++) limiter.channelRefused('s', 0, 458)
  assert.ok(limiter.channelAskIn('s', 0) > 5000)
  setClock(HOUR)
  assert.equal(limiter.channelAskIn('s', 0), 0)
  setClock(0)
})

test('a TV without power is let go of after the clock was put back, and kept through a sleep', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let clock = 0
  const real = performance.now.bind(performance)
  performance.now = () => real() + clock
  Date.now = () => now() + clock
  const tick = (seconds) => { for (let i = 0; i < seconds; i++) { clock += 1000; mock.timers.tick(1000) } }
  try {
    let closed = false
    const t = new Tuner({
      id: 't1', channel: { id: 'c', name: 'C' }, sourceId: 's', profile: 'original', label: 'C',
      input: { describe: '', start () {}, stop () {} }, bufferDir: dir, bufferBytes: 1, audioFix: 'off',
      onClose: () => { closed = true },
    })
    t.polled('tv', {})
    t.streamOpened('tv', {})
    tick(5)
    Date.now = () => now() + clock - HOUR
    tick(60)
    assert.equal(t.viewerCount, 1)
    tick(25)
    assert.equal(t.viewerCount, 0, 'gone after its time')
    // Another one, and the computer sleeps for an hour: nobody could ask for anything meanwhile
    t.polled('tablet', {})
    t.streamOpened('tablet', {})
    clock += HOUR
    tick(10)
    assert.equal(t.viewerCount, 1, 'it has its time again from when the computer woke')
    tick(90)
    assert.equal(t.viewerCount, 0)
    tick(30)
    assert.ok(closed)
  } finally {
    performance.now = real
    Date.now = now
    mock.timers.reset()
  }
})

test('a phone that has gone is let go of after the clock was put back', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let clock = 0
  const real = performance.now.bind(performance)
  performance.now = () => real() + clock
  Date.now = () => now() + clock
  const proc = { exitCode: null, signalCode: null, on () {}, kill () { this.exitCode = 0 } }
  try {
    const hls = new HlsSessions({ paths: { tmp: dir }, log () {} })
    let ended = 0
    const s = hls.open('live:c|lane=u:1', 'u', true, () => ({ proc, stop: () => { ended++ } }))
    assert.ok(existsSync(s.dir))
    Date.now = () => now() + clock - HOUR
    for (let i = 0; i < 30; i++) { clock += 1000; mock.timers.tick(1000) }
    assert.equal(ended, 1)
    hls.close()
    assert.ok(!existsSync(s.dir), 'and nothing is left when the server stops')
  } finally {
    performance.now = real
    Date.now = now
    mock.timers.reset()
  }
})

// The connection a film was looked into over is the one it is then played over (stream/handedOn.ts), unless nobody
// comes for it or somebody else needs it. And a conversion that a plan promised has a place of its own until its
// ffmpeg runs (Vod.letIn, Tuners.roomToConvert). With a stand-in for the provider; no server is started.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const MB = 1024 * 1024
const FILM = Buffer.alloc(30 * MB, 7)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let dir, provider, address, real, films = 0, asked = 0, open = 0

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-handed-'))
  mkdirSync(join(dir, 'buffers'))
  const src = fileURLToPath(new URL('../src/', import.meta.url))
  const outfile = join(dir, 'all.mjs')
  await build({
    stdin: {
      resolveDir: src,
      contents: `export { FilmLanes } from './stream/filmLanes'
        export { overOneConnection } from './stream/oneConnection'
        export { ConnectionLimiter } from './net/limiter'
        export { Tuners } from './stream/tuners'
        export { Vod } from './stream/vod'`,
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error',
  })
  real = await import(pathToFileURL(outfile))
  provider = createServer((req, res) => {
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    asked++
    open++
    res.on('close', () => open--)
    res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': `bytes ${from}-${FILM.length - 1}/${FILM.length}` })
    res.end(FILM.subarray(from))
  })
  await new Promise((r) => provider.listen(0, '127.0.0.1', r))
  address = `http://127.0.0.1:${provider.address().port}`
})
after(() => {
  provider.close()
  provider.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
})

const app = (more = {}) => ({
  settings: {
    maxTranscodes: 1, timeshiftMinutes: 1, audioFix: 'off', tunerLingerSeconds: 20, userAgent: 'x', hwaccel: 'none',
  },
  paths: { buffers: join(dir, 'buffers') },
  limiter: new real.ConnectionLimiter(() => [1]),
  onSettings () {}, events: { send () {} }, log () {}, source: () => undefined, ...more,
})

/** A film somebody has just pressed Play on: ffprobe has read the beginning of it, over a stream of the provider's */
async function lookedInto (lanes, limiter) {
  while (open) await sleep(10)
  asked = 0
  const film = { id: 'f' + ++films, sourceId: 's', input: `${address}/${films}.mp4`, title: 'Film' }
  const slot = await limiter.acquire('s', 'probe Film', { kind: 'probe', soon: true })
  const got = await fetch(await real.overOneConnection(slot, film.input))
  const reader = got.body.getReader()
  await reader.read()
  await reader.cancel()
  lanes.handOn(slot, 'tv')
  return film
}

test('a film goes on over the connection it was looked into over', async () => {
  const a = app()
  const lanes = new real.FilmLanes(a)
  const film = await lookedInto(lanes, a.limiter)
  const lane = lanes.laneFor('user:lane', 'tv', film, 'Ann')
  assert.ok(lane.slot, 'it has its stream already')
  assert.deepEqual(a.limiter.users('s'), ['Ann: Film'], 'which is said to be somebody\'s, not a look')
  const taker = lane.reader.enter(0)
  let had = 0
  while (had < 10 * MB) {
    const part = lane.reader.have(taker)
    if (!part) { await lane.reader.more(taker); continue }
    lane.reader.took(taker, part.length)
    had += part.length
  }
  assert.equal(asked, 1, 'and the provider was asked once')
  lane.end()
  assert.equal(a.limiter.inUse('s'), 0)
})

test('ffmpeg reads on through it as well', async () => {
  const a = app()
  const lanes = new real.FilmLanes(a)
  const film = await lookedInto(lanes, a.limiter)
  assert.equal(lanes.handed('phone', film.input, 'x'), undefined, 'another device has no part in it')
  const { slot } = lanes.handed('tv', film.input, 'Ann: Film')
  const got = await (await fetch(await real.overOneConnection(slot, film.input), {
    headers: { range: `bytes=0-${8 * MB - 1}` },
  })).arrayBuffer()
  assert.equal(got.byteLength, 8 * MB)
  assert.equal(asked, 1)
  slot.release()
})

test('it goes to whoever needs a stream, and back by itself when nobody comes', async () => {
  const a = app()
  const lanes = new real.FilmLanes(a)
  await lookedInto(lanes, a.limiter)
  assert.ok(lanes.quietFilms.using('s'))
  assert.ok(lanes.quietFilms.giveWay('s'))
  assert.equal(a.limiter.inUse('s'), 0)
  await sleep(700)
  const film = await lookedInto(lanes, a.limiter)
  const other = lanes.laneFor('user:lane', 'tv', { ...film, input: film.input + '?other' })
  assert.equal(other.slot, undefined, 'the player went on to another film')
  assert.equal(a.limiter.inUse('s'), 0)
  await sleep(700)
  await lookedInto(lanes, a.limiter)
  assert.equal(a.limiter.inUse('s'), 1)
  await sleep(6200)
  assert.equal(a.limiter.inUse('s'), 0)
  assert.equal(open, 0)
})

test('two devices asking at once do not both get the last conversion, and one that asks again keeps its own', async () => {
  const a = app()
  const tuners = new real.Tuners(a)
  const vod = new real.Vod(a, {})
  vod.plans.roomToConvert = (promised) => tuners.roomToConvert(promised)
  vod.plans.promiseOver = (promised) => tuners.conversionBegan(promised)
  const film = { id: 'f' }
  const began = Date.now()
  const both = await Promise.all([vod.plans.letIn('tv', film), vod.plans.letIn('phone', film)])
  assert.deepEqual(both, [true, false])
  const again = Date.now()
  assert.equal(await vod.plans.letIn('tv', film), true, 'the same device: another film, or the same once more')
  assert.ok(Date.now() - again < 50, 'which costs no time')
  vod.plans.began('plan:tv')
  assert.equal(await vod.plans.letIn('phone', film), true, 'its ffmpeg runs, and is counted by itself')
  vod.plans.began('plan:phone')
  assert.ok(Date.now() - began < 5000)
})

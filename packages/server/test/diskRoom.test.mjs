// A disk that is nearly full: what is only kept for comfort (rewinding, films) stops growing and gives way to a
// recording, and what goes wrong is said in words, without where on the server it was. And what still runs when the
// server stops ends with it. Pretend free space, real files.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-disk-'))
/** What is free (bytes), as the server is told */
globalThis.freeNow = 100e9
const stand = join(dir, 'disk.ts')
writeFileSync(stand, `export * from ${JSON.stringify(join(src, 'disk.ts'))}
export const freeOn = () => (globalThis as any).freeNow
export const sameDisk = () => true`)
const out = join(dir, 'all.mjs')
await build({
  stdin: {
    contents: `export { RingBuffer } from './stream/ringbuffer'
      export { HlsSessions } from './stream/hls'
      export { Recorder } from './record/recorder'
      export { sendError, HttpError } from './http/router'
      export { keepFilmsIn, keepRead, keepsFilms, readKept } from './stream/filmKept'
      export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  plugins: [{
    name: 'stand-in',
    setup: (b) => { b.onResolve({ filter: /\/disk$/ }, () => ({ path: stand })) },
  }],
})
const {
  RingBuffer, HlsSessions, Recorder, sendError, HttpError, keepFilmsIn, keepRead, keepsFilms, readKept, Db,
} = await import(pathToFileURL(out).href)
const TS = 188, MB = 1024 * 1024
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const piece = (n) => Buffer.alloc(TS * 5000, n)
/** Whatever a buffer says it has is what came last (each piece is full of its own number) */
function right (ring) {
  for (let at = ring.start; at < ring.total; at += TS * 777) {
    const { data } = ring.read(at, TS)
    assert.ok(data.every((x) => x === Math.floor(at / (TS * 5000)) % 251), `at ${at}`)
  }
}
const fill = (ring, from, to) => { for (let n = from; n < to; n++) ring.append(piece(n % 251)) }
after(() => rmSync(dir, { recursive: true, force: true }))

test('rewinding goes no further back than minutes on a disk that is nearly full', () => {
  globalThis.freeNow = 100e9
  const roomy = new RingBuffer(join(dir, 'roomy'), 300 * MB)
  fill(roomy, 0, 150)
  assert.equal(roomy.start, 0, 'with room there is nothing to give up')
  globalThis.freeNow = 0.5e9
  fill(roomy, 150, 260)
  assert.ok(roomy.capacity < 170 * MB, `${roomy.capacity / MB} MB is its size from then on`)
  right(roomy)
  const tight = new RingBuffer(join(dir, 'tight'), 300 * MB)
  fill(tight, 0, 200)
  assert.ok(tight.capacity > 60 * MB && tight.capacity < 85 * MB, `${tight.capacity / MB} MB`)
  right(tight)
  tight.close()
  roomy.close()
})

test('a buffer gives its room back and goes on from where it was', () => {
  globalThis.freeNow = 100e9
  for (const [what, size, n] of [['growing', 300 * MB, 60], ['full', 40 * MB, 90]]) {
    const ring = new RingBuffer(join(dir, what), size)
    fill(ring, 0, n)
    const { total } = ring
    assert.ok(ring.shrink() > 20 * MB, what)
    assert.equal(ring.total, total)
    assert.ok(ring.total - ring.start > 10 * MB, 'some seconds are left')
    assert.ok(statSync(ring.path).size < 12 * MB, 'and the file is as small')
    right(ring)
    fill(ring, n, n + 40)
    right(ring)
    assert.equal(ring.read(0, TS).data, null, 'whoever was further back is told')
    assert.equal(ring.shrink(), 0, 'there is no more to be had')
    ring.close()
  }
  const small = new RingBuffer(join(dir, 'small'), 40 * MB)
  fill(small, 0, 3)
  assert.equal(small.shrink(), 0)
  right(small)
  small.close()
})

const db = new Db(join(dir, 'test.db'))
const recordings = join(dir, 'recordings')
const told = [], logged = []
const app = {
  db,
  settings: { recordingsDir: recordings },
  paths: { recordings, tmp: dir, buffers: dir },
  log: (level, text) => { logged.push(text) },
  changed () {},
  events: { send () {} },
  phone: { tell: (what) => { told.push(what) } },
  onSettings () {},
}
/** A channel that sends a piece every 20 ms, with a buffer that says how often it was made smaller */
const channelOn = (more = {}) => ({
  recordings: new Set(), startTime: Date.now(), closed: false, total: 0, shrunk: 0,
  buffer: { shrink () { this.times = (this.times ?? 0) + 1; return 50e6 } },
  offsetAt: () => 0, keyframeBefore: (x) => x, liveOffset: () => 0, removeViewer () {},
  async * readFrom (_, signal) {
    while (!signal.aborted) { await sleep(20); yield piece(1).subarray(0, TS * 200) }
  },
  ...more,
})
const ended = async (recorder, id) => {
  for (let i = 0; recorder.get(id).status === 'recording'; i++) { assert.ok(i < 100); await sleep(50) }
  return recorder.get(id)
}

test('a recording goes before rewinding and films', async () => {
  const own = channelOn(), other = channelOn()
  const recorder = new Recorder(app, { open: async () => own, all: () => [own, other] })
  assert.ok(keepFilmsIn(join(dir, 'films')))
  globalThis.freeNow = 100e9
  keepRead('film', 1000, 0, Buffer.alloc(100, 7))
  // (written by the way: on a busy computer that takes a moment)
  for (let i = 0; i < 40 && !await readKept('film', 1000, 0, 100); i++) await sleep(50)
  assert.equal((await readKept('film', 1000, 0, 100))?.length, 100)
  const rec = await recorder.start({ id: 'c', name: 'C' }, { title: 'Late', until: Date.now() + 60_000 })
  await sleep(2100)
  assert.equal(other.buffer.times, undefined, 'nothing is given up while there is room')
  globalThis.freeNow = 100e6
  await sleep(2200)
  assert.ok(other.buffer.times >= 1)
  assert.ok(own.buffer.times >= 1)
  assert.equal(await readKept('film', 1000, 0, 100), undefined)
  assert.ok(!keepsFilms())
  assert.ok(logged.some((x) => /rewinding is down to seconds/.test(x)))
  assert.ok(recorder.isActive(rec.id), 'and it goes on')
  recorder.stop(rec.id, true)
  await ended(recorder, rec.id)
  recorder.stopAll()
  globalThis.freeNow = 100e9
})

test('one that still copies what was before it began keeps the buffer it copies from', async () => {
  const own = channelOn({ total: 50e6 }), other = channelOn()
  const recorder = new Recorder(app, { open: async () => own, all: () => [own, other] })
  globalThis.freeNow = 100e6
  const rec = await recorder.start({ id: 'c', name: 'C' }, { title: 'Early', until: Date.now() + 60_000 })
  await sleep(300)
  assert.ok(other.buffer.times >= 1)
  assert.equal(own.buffer.times, undefined)
  recorder.stop(rec.id, true)
  await ended(recorder, rec.id)
  recorder.stopAll()
  globalThis.freeNow = 100e9
})

test('a recording the disk had no more room for is told as a part of it, in words', async () => {
  const full = Object.assign(new Error("ENOSPC: no space left on device, write '/srv/secret'"), { code: 'ENOSPC' })
  const own = channelOn()
  const recorder = new Recorder(app, { open: async () => own, all: () => [own] })
  const rec = await recorder.start({ id: 'c', name: 'C' }, { title: 'Film night', until: Date.now() + 3600_000 })
  await sleep(300)
  recorder.active.get(rec.id).out.destroy(full)
  const done = await ended(recorder, rec.id)
  assert.equal(done.status, 'done')
  assert.match(done.error, /^The server's disk is full\. It was recorded up to there\.$/)
  assert.ok(done.missing > 3500 && done.missing <= 3600, `${done.missing} s of it are missing`)
  assert.match(told.at(-1).title, /Only part was recorded/)
  assert.ok(!told.at(-1).text.includes('/srv'))
  recorder.stopAll()
})

test("an error of the system's own is not passed on: it has the server's folders in it", () => {
  const error = console.error
  console.error = () => undefined
  const answer = (e) => {
    let said
    const res = { headersSent: false, writeHead (status) { said = { status } }, end (text) { Object.assign(said, JSON.parse(text)) } }
    sendError({ res, req: { method: 'POST' }, url: new URL('http://x/api/play') }, e)
    return said
  }
  const fault = (message, more) => Object.assign(new Error(message), more)
  try {
    const { status, error: said } = answer(fault("ENOSPC: no space left on device, open '/home/ann/x'", { code: 'ENOSPC', syscall: 'open' }))
    assert.deepEqual([status, said], [500, "The server's disk is full."])
    for (const e of [
      fault("ENOENT: no such file or directory, open '/home/ann/x'", { code: 'ENOENT', syscall: 'open', path: '/home/ann/x' }),
      fault('connect ECONNREFUSED 10.0.0.4:80', { code: 'ECONNREFUSED', syscall: 'connect' }),
      fault('Provided value cannot be bound to SQLite parameter 2.', { code: 'ERR_INVALID_ARG_TYPE' }),
      new TypeError("Cannot read properties of undefined (reading 'map')"),
    ]) assert.match(answer(e).error, /^Something went wrong on the server/)
    // What was written for people stays as it is, and what the page goes by too
    assert.equal(answer(new Error('The server is already converting.')).error, 'The server is already converting.')
    assert.deepEqual(answer(new HttpError(409, 'In use.', 'busy')), { status: 409, error: 'In use.', code: 'busy' })
    const limit = fault('All in use.', { status: 409, code: 'connection_limit', busy: [1] })
    assert.deepEqual(answer(limit), { status: 409, error: 'All in use.', code: 'connection_limit', busy: [1] })
  } finally { console.error = error }
})

test('no folder for an iPhone: said in words', () => {
  const tmp = join(dir, 'phone')
  mkdirSync(tmp)
  const hls = new HlsSessions({ paths: { tmp }, log () {} })
  rmSync(join(tmp, 'hls'), { recursive: true })
  writeFileSync(join(tmp, 'hls'), '')
  assert.throws(() => hls.open('k', 'u', false, () => assert.fail('it has nowhere to go')), (e) => {
    assert.equal(e.status, 507)
    assert.ok(!e.message.includes(tmp), e.message)
    return true
  })
  hls.close()
})

test('the server stops: what still makes a film for a phone ends with it', { skip: process.platform === 'win32' }, async () => {
  const tmp = join(dir, 'stops')
  const hls = new HlsSessions({ paths: { tmp }, log () {} })
  // (ffmpeg takes its time to stop when it is asked to: one that doesn't listen at all)
  const proc = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log(1); setInterval(() => {}, 1000)"])
  await new Promise((r) => proc.stdout.once('data', r))
  hls.open('vod|lane=u:1', 'u', false, () => ({ proc }))
  const over = new Promise((r) => proc.on('exit', (code, signal) => r(signal)))
  hls.close()
  assert.equal(await over, 'SIGKILL')
  assert.ok(!existsSync(join(tmp, 'hls')))
})

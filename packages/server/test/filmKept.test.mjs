// What is read of a provider's film is kept on the disk while it plays (stream/filmKept.ts, sendFilm.ts): a place
// that was read once needs no provider again, nothing is fetched that nobody read, and a picture can be taken
// from what is there. With a stand-in for the provider that counts what it is asked for.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const MB = 1024 * 1024
const FILM = Buffer.alloc(100 * MB)
for (let i = 0; i < FILM.length; i += 4) FILM.writeUInt32LE(i, i)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const src = (name) => fileURLToPath(new URL(`../src/stream/${name}.ts`, import.meta.url))

let dir, provider, ours, m, film
/** Where the provider was asked to send from (MB), and how much it has sent in all */
let asked = [], sent = 0

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-kept-'))
  const out = join(dir, 'kept.mjs')
  // (one bundle: what is remembered and what is kept are one copy each, as in the server)
  buildSync({
    stdin: {
      contents: `export * from ${JSON.stringify(src('sendFilm'))}\nexport * from ${JSON.stringify(src('filmReader'))}\n`
        + `export * from ${JSON.stringify(src('filmKept'))}\n`,
      resolveDir: dir,
    },
    bundle: true, format: 'esm', platform: 'node', outfile: out,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
  })
  m = await import(pathToFileURL(out))
  provider = createServer((req, res) => {
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range)[1])
    asked.push(from / MB)
    res.writeHead(206, {
      'content-type': 'video/mp4', 'content-range': `bytes ${from}-${FILM.length - 1}/${FILM.length}`,
    })
    // (at its own pace, as a provider sends a film: what isn't taken isn't sent)
    let at = from
    const more = () => {
      while (at < FILM.length && !res.destroyed) {
        const part = FILM.subarray(at, at + MB)
        at += part.length
        sent += part.length
        if (!res.write(part)) return
      }
      if (!res.destroyed) res.end()
    }
    res.on('drain', more)
    more()
  })
  await new Promise((r) => provider.listen(0, '127.0.0.1', r))
  film = `http://127.0.0.1:${provider.address().port}/film.mp4`
  m.keepFilmsIn(join(dir, 'films'))
})
after(() => {
  m.forgetAllKept()
  for (const s of [provider, ours]) { s?.close(); s?.closeAllConnections() }
  rmSync(dir, { recursive: true, force: true })
})

/** A player's reader of the film: a new one each time, as after it was closed and opened again */
function player () {
  let freed = 0
  const slot = {
    soon: false, url: (a) => a, full: () => undefined, refused: () => undefined, note: () => undefined,
    hungUp: () => { freed = Date.now() }, rest: () => Math.max(0, freed + 100 - Date.now()),
    came: () => undefined, wasFull: () => false,
  }
  const reader = new m.FilmReader(film, async () => slot)
  ours?.close()
  ours?.closeAllConnections()
  ours = createServer((req, res) => {
    const ctrl = new AbortController()
    res.on('close', () => ctrl.abort())
    m.sendFilm(res, { reader, range: req.headers.range, signal: ctrl.signal, stays: 50 }).catch(() => res.destroy())
  })
  return new Promise((r) => ours.listen(0, '127.0.0.1', () => r({
    reader,
    /** Reads [from, to) MB of the film, as a player does that plays through it */
    read: async (from, to) => {
      const res = await fetch(`http://127.0.0.1:${ours.address().port}/`, {
        headers: { range: `bytes=${from * MB}-${to * MB - 1}` },
      })
      const got = Buffer.from(await res.arrayBuffer())
      assert.equal(res.status, 206)
      assert.equal(Buffer.compare(got, FILM.subarray(from * MB, to * MB)), 0, `the film's own bytes, ${from} to ${to} MB`)
    },
  })))
}

test('the list of what is there: stretches join, and a hole ends a run', () => {
  const has = []
  assert.equal(m.addRange(has, 10, 20), 10)
  assert.equal(m.addRange(has, 30, 40), 10)
  assert.equal(m.addRange(has, 15, 32), 10, 'only what is new counts')
  assert.deepEqual(has, [[10, 40]])
  assert.equal(m.addRange(has, 40, 50), 10)
  assert.equal(m.addRange(has, 0, 5), 5)
  assert.deepEqual(has, [[0, 5], [10, 50]])
  assert.deepEqual([m.runFrom(has, 0), m.runFrom(has, 5), m.runFrom(has, 12), m.runFrom(has, 50)], [5, 0, 38, 0])
})

test('what was read once comes from the disk: the provider is not asked for it again', async () => {
  const first = await player()
  await first.read(0, 40)
  // (written behind the reader's back: a moment, and it is there)
  await sleep(500)
  first.reader.close()
  const connections = asked.length
  const before = sent
  // Another evening's reader would know nothing of the film. This one has the disk.
  const again = await player()
  await again.read(20, 21)
  await again.read(3, 39)
  // …and so does what the first one had fetched ahead of where it was read to: after a pause that is what plays
  // first, and the provider may not be ready for another connection yet
  await again.read(40, 50)
  assert.equal(asked.length, connections, 'no connection to the provider: ' + asked.slice(connections).join(', '))
  assert.equal(sent, before, 'and nothing sent by it')
  again.reader.close()
})

test('only what somebody read is fetched: the rest of the film stays where it is', async () => {
  // 40 MB were read, and the reader looks 16 MB ahead of whoever reads: not much more than that has come
  assert.ok(sent < 70 * MB, `the provider sent ${Math.round(sent / MB)} MB of 100`)
  const p = await player()
  const connections = asked.length
  // A place nobody has been to is asked of the provider as ever
  await p.read(90, 91)
  assert.equal(asked.length, connections + 1)
  p.reader.close()
})

test('ffmpeg is given what is kept, and nothing else', async () => {
  const address = await m.keptAddress(film)
  assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/film\.mp4$/)
  const connections = asked.length
  const there = await fetch(address, { headers: { range: `bytes=${20 * MB}-${21 * MB - 1}` } })
  assert.equal(there.status, 206)
  assert.equal(Buffer.compare(Buffer.from(await there.arrayBuffer()), FILM.subarray(20 * MB, 21 * MB)), 0)
  // A place that was never read isn't there, and nobody goes to the provider for it
  assert.equal((await fetch(address, { headers: { range: `bytes=${70 * MB}-` } })).status, 404)
  // One that begins in what is kept and runs into a hole breaks off, so that it isn't taken for the whole of it
  const short = await fetch(address, { headers: { range: `bytes=${38 * MB}-${80 * MB}` } })
  await assert.rejects(short.arrayBuffer())
  assert.equal(asked.length, connections)
  assert.equal(await m.keptAddress('http://127.0.0.1:1/another.mp4'), undefined)
})

test('…and no more of it from any place on than was asked for', async () => {
  const address = await m.keptAddress(film, 0.01)
  const r = await fetch(address, { headers: { range: 'bytes=0-' } })
  let got = 0
  await assert.rejects(async () => { for await (const d of r.body) got += d.length }, 'broken off, not ended')
  // (all that is kept there, which is less than the least that is given)
  assert.ok(got <= 32 * MB, `${got / MB} MB`)
  const whole = `http://127.0.0.1:1/whole.mp4`
  for (let at = 0; at < 50 * MB; at += MB) m.keepRead(whole, FILM.length, at, FILM.subarray(at, at + MB))
  while (!(await m.readKept(whole, FILM.length, 49 * MB, 1))) await sleep(10)
  const some = await fetch(await m.keptAddress(whole, 0.4), { headers: { range: `bytes=${2 * MB}-` } })
  got = 0
  await assert.rejects(async () => { for await (const d of some.body) got += d.length })
  assert.ok(got > 38 * MB && got <= 40 * MB, `${got / MB} MB`)
  assert.equal((await fetch(some.url, { headers: { range: `bytes=${42 * MB}-` } })).status, 404, 'and that was all')
  m.forgetKept(whole)
})

test('which parts have played is kept with the film, for whoever looks for a place in it later', () => {
  assert.deepEqual(m.seenOf(film), [])
  m.noteSeen(film, [[0, 31.4], [600, 640]])
  m.noteSeen(film, [[30, 45], ['a', 9], [9, 3], 'x', [-5, 2]])
  assert.deepEqual(m.seenOf(film), [[0, 45], [600, 640]])
  // (of a film nothing is kept of, nothing is known either)
  m.noteSeen('http://127.0.0.1:1/another.mp4', [[0, 10]])
  assert.deepEqual(m.seenOf('http://127.0.0.1:1/another.mp4'), [])
})

test('nothing is left behind when the server stops', () => {
  assert.equal(readdirSync(join(dir, 'films')).length, 1)
  m.forgetAllKept()
  assert.deepEqual(readdirSync(join(dir, 'films')), [])
  assert.deepEqual(m.seenOf(film), [], 'nor of what had played')
})

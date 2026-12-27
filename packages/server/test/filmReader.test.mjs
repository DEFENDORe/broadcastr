// The reader of a provider's film (stream/filmReader.ts): one connection, however many places the film is read in,
// and as few changes of place as there can be. With a stand-in for the provider, so every order of things can be
// tried: what comes while nobody waits for it, readers that leave, connections that break off.

import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const MB = 1024 * 1024
const PORT = 9975
const FILM = Buffer.alloc(60 * MB)
for (let i = 0; i < FILM.length; i += 4) FILM.writeUInt32LE(i, i)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let dir, provider, FilmReader
let asked = [], open = 0, breaks = 0, films = 0
/** So much a second (bytes), in one go: some send a film little faster than it plays. 0: all there is */
let portion = 0
/** This many answers begin and then stop coming, with the connection still open */
let silent = 0

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-reader-'))
  const out = join(dir, 'reader.mjs')
  buildSync({
    entryPoints: [fileURLToPath(new URL('../src/stream/filmReader.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: out,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
  })
  ;({ FilmReader } = await import(pathToFileURL(out)))
  provider = createServer((req, res) => {
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range)[1])
    assert.equal(open, 0, 'never two connections at once')
    asked.push(from / MB)
    open++
    res.on('close', () => open--)
    res.writeHead(206, {
      'content-type': 'video/mp4', 'content-range': `bytes ${from}-${FILM.length - 1}/${FILM.length}`,
    })
    if (portion) {
      let at = from
      const send = () => res.write(FILM.subarray(at, at += portion))
      const timer = setInterval(send, 1000)
      res.on('close', () => clearInterval(timer))
      send()
      return
    }
    if (silent) { silent--; res.write(FILM.subarray(from, from + 2 * MB)); return }
    if (!breaks) { res.end(FILM.subarray(from)); return }
    breaks--
    res.write(FILM.subarray(from, from + 2 * MB), () => setTimeout(() => res.destroy(), 20))
  })
  await new Promise((r) => provider.listen(PORT, '127.0.0.1', r))
})
beforeEach(async () => {
  while (open) await sleep(10)
  asked = []
  breaks = portion = silent = 0
})
after(() => {
  provider.close()
  provider.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
})

/** What was told for the log, and how long the provider may take to notice each hang-up */
let notes = [], lags = []
/** A reader of a film nobody has read yet, whose beginning was asked for */
async function reading () {
  // (readers of one login share a slot, which makes them wait; here each has its own)
  while (open) await sleep(10)
  let freed = 0
  const slot = {
    soon: false, url: (a) => a, full: () => undefined, refused: () => undefined, note: (what) => notes.push(what),
    hungUp: (lag) => { freed = Date.now(); lags.push(lag) }, rest: () => Math.max(0, freed + 100 - Date.now()),
    came: () => undefined, wasFull: () => false,
  }
  const reader = new FilmReader(`http://127.0.0.1:${PORT}/${++films}.mp4`, async () => slot)
  assert.equal(await reader.first('bytes=0-', 0, new AbortController().signal), undefined)
  return reader
}
/** Takes so much of the film from where somebody is, and looks whether it is the film */
async function take (reader, t, bytes) {
  for (const end = t.at + bytes; t.at < end;) {
    const d = reader.have(t)
    if (!d) { await within(reader.more(t), `at ${t.at}`); continue }
    const part = d.subarray(0, Math.min(d.length, end - t.at))
    assert.equal(Buffer.compare(part, FILM.subarray(t.at, t.at + part.length)), 0, `at ${t.at}`)
    reader.took(t, part.length)
  }
}
const within = (p, what, ms = 4000) =>
  Promise.race([p, sleep(ms).then(() => assert.fail(`nothing came ${what}`))])

test('read from front to back, also over connections that break off', async () => {
  const reader = await reading()
  const t = reader.enter(0)
  await take(reader, t, 20 * MB)
  breaks = 2
  await take(reader, t, 40 * MB)
  assert.equal(t.at, FILM.length)
  assert.ok(asked.length <= 4, `asked at ${asked}`)
  reader.close()
})

test('a provider that holds the connection and sends nothing more is hung up on, and asked for the rest', async () => {
  silent = 1
  const reader = await reading()
  const t = reader.enter(0)
  const began = Date.now()
  await take(reader, t, 2 * MB)
  // (nobody waits: it is left alone)
  assert.deepEqual(asked, [0])
  await reader.more(t)
  assert.ok(Date.now() - began >= 9000, 'given its time')
  await take(reader, t, 4 * MB)
  assert.deepEqual(asked, [0, 2])
  assert.ok(lags.at(-1) >= 1000, 'and longer than usual to notice the hang-up')
  reader.close()
})

test('two places at once: the connection seldom changes over', async () => {
  const reader = await reading()
  const picture = reader.enter(0), sound = reader.enter(50 * MB)
  for (let n = 0; n < 30; n++) { await take(reader, picture, MB); await take(reader, sound, 50_000) }
  assert.ok(asked.length <= 4, `asked at ${asked}`)
  reader.close()
})

test('a device watching along elsewhere in the film lets the other one read, and gets its turn', async () => {
  const reader = await reading()
  const leads = reader.enter(0), along = reader.enter(50 * MB, true)
  const both = await Promise.all([
    take(reader, leads, 4 * MB).then(() => Date.now()), take(reader, along, 50_000).then(() => Date.now()),
  ])
  assert.ok(both[0] <= both[1], 'the one that leads first')
  assert.ok(asked.length <= 3, `asked at ${asked}`)
  reader.close()
})

test('what came while nobody waited for it is not waited for', async () => {
  const reader = await reading()
  const t = reader.enter(0)
  await take(reader, t, MB)
  // It goes on by itself until there is enough in hand, and then nothing more comes
  await sleep(500)
  await within(reader.more(t), 'though it is there', 300)
  reader.close()
})

test('a place left again at once is never asked for', async () => {
  const reader = await reading()
  const first = reader.enter(0)
  await take(reader, first, MB)
  reader.leave(first)
  for (const at of [30, 40, 50]) {
    const passed = reader.enter(at * MB)
    const waits = assert.rejects(reader.more(passed), { name: 'AbortError' })
    await sleep(20)
    reader.leave(passed)
    await waits
  }
  await take(reader, reader.enter(35 * MB), MB)
  assert.deepEqual(asked, [0, 35])
  reader.close()
})

test('closed: whoever waits is told, and the provider is let go of', async () => {
  const reader = await reading()
  const waits = assert.rejects(reader.more(reader.enter(45 * MB)), { name: 'AbortError' })
  reader.close()
  await waits
  await assert.rejects(reader.more(reader.enter(0)), { name: 'AbortError' })
  await sleep(100)
  assert.equal(open, 0)
})

test('how long the provider takes to notice a hang-up goes by how it sends', async () => {
  const hangUpAfter = async (bytes) => {
    const reader = await reading()
    await take(reader, reader.enter(0), bytes)
    lags = []
    reader.close()
    return lags[0]
  }
  // In portions, a second apart: with the next one
  portion = MB
  assert.ok(await hangUpAfter(2.5 * MB) >= 900, `${lags[0]} ms`)
  // All at once, and then it waits for us: right away
  portion = 0
  const reader = await reading()
  await take(reader, reader.enter(0), MB)
  await sleep(1600)
  lags = []
  reader.close()
  assert.equal(lags[0], 0)
  // Hung up too soon to tell: as the last time
  assert.equal(await hangUpAfter(MB), undefined)
})

test('the log is told how a film came, and not from where', async () => {
  const reader = await reading()
  const t = reader.enter(0)
  await take(reader, t, 200_000)
  notes = []
  reader.close()
  assert.equal(notes.length, 1)
  assert.match(notes[0], /^sent a film over 1 connection: at 0\.0% after \d\.\d s, [\d.]+ MB in \d\.\d s$/)
})

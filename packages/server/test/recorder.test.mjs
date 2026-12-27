// The recorder by itself (src/record/recorder.ts): the name a recording's file gets, whatever alphabet its title
// is in, and when it ends, however far off that is. The real code with a real database and a channel that sends
// nothing.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-recorder-'))
const out = join(dir, 'recorder.mjs')
buildSync({
  stdin: {
    contents: `export { Recorder, freeName, minutesAsked } from './record/recorder'; export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { Recorder, freeName, minutesAsked, Db } = await import(pathToFileURL(out).href)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DAY = 86400_000
const recordings = join(dir, 'recordings')
const db = new Db(join(dir, 'test.db'))
const app = {
  db,
  settings: { recordingsDir: recordings },
  paths: { recordings },
  log () {},
  changed () {},
  events: { send () {} },
  onSettings () {},
}
/** A channel that is open and sends nothing, until whoever reads it gives up */
const tuners = {
  open: async () => ({
    recordings: new Set(),
    startTime: Date.now(),
    closed: false,
    offsetAt: () => 0,
    keyframeBefore: (offset) => offset,
    liveOffset: () => 0,
    removeViewer () {},
    async * readFrom (_, signal) {
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      throw Object.assign(new Error('given up'), { name: 'AbortError' })
    },
  }),
}
const recorder = new Recorder(app, tuners)
const channel = { id: 'one', name: 'One', sourceId: 'src', group: 'News' }
/** Waits until a recording that has ended is written down as that */
async function saved (id) {
  for (let i = 0; recorder.get(id).status === 'recording'; i++) {
    assert.ok(i < 100, 'it is never written down as ended')
    await sleep(50)
  }
  return recorder.get(id)
}
after(() => {
  recorder.stopAll()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('a long title in any alphabet gives a file name that can be written', () => {
  const at = Date.UTC(2026, 0, 2, 20, 15)
  const titles = {
    // (150 letters and no spaces: with some, 120 letters of it just fitted)
    Cyrillic: 'Достопримечательности'.repeat(8).slice(0, 150),
    Greek: 'Ένας πολύ μεγάλος τίτλος εκπομπής. '.repeat(5).slice(0, 150),
    Japanese: 'とても長い番組のタイトルです。'.repeat(10),
    Thai: 'ชื่อรายการที่ยาวมากจริงๆ '.repeat(8),
    'film clappers': '🎬'.repeat(90),
  }
  for (const [what, title] of Object.entries(titles)) {
    const file = freeName(recordings, 'Первый канал', title, at)
    const [folder, name] = file.split(sep)
    assert.ok(Buffer.byteLength(name) <= 255, `${what}: ${Buffer.byteLength(name)} bytes`)
    assert.ok(name.isWellFormed() && !name.includes('\ufffd'), `${what}: no half a letter`)
    assert.ok(name.startsWith(title.slice(0, 40)), `${what}: it begins as the title does`)
    // (and there is room for the "(2)" of one begun twice in a minute)
    mkdirSync(join(recordings, folder), { recursive: true })
    writeFileSync(join(recordings, file), '')
    const second = freeName(recordings, 'Первый канал', title, at)
    assert.notEqual(second, file)
    writeFileSync(join(recordings, second), '')
  }
  // What was short enough is as it was, and so is where a long one in Latin letters is cut
  assert.match(freeName(recordings, 'News: 24/7', 'What? A "Title"', at), /^News 24 7[\\/]What A Title \d{4}-\d\d-\d\d \d{4}\.ts$/)
  const long = freeName(recordings, 'One', 'x'.repeat(300), at).split(sep)[1]
  assert.equal(long.length, 120 + ' 2026-01-02 2015.ts'.length)
  assert.match(freeName(recordings, '..', '   ', at), /^Recording[\\/]Recording /)
})

test('an end too far off for a timer is waited for, and does not end the recording as it begins', async () => {
  const far = await recorder.start(channel, { title: 'Far off', until: Date.now() + 40 * DAY })
  const near = await recorder.start(channel, { title: 'Longer', until: Date.now() + 60_000 })
  recorder.extend(near.id, 40 * 24 * 60)
  await sleep(400)
  assert.deepEqual([recorder.isActive(far.id), recorder.isActive(near.id)], [true, true])
  recorder.stop(far.id, true)
  recorder.stop(near.id, true)
  assert.deepEqual([recorder.isActive(far.id), recorder.isActive(near.id)], [false, false])
  await saved(far.id)
  await saved(near.id)
})

test('a recording still ends at its time', async () => {
  const began = Date.now()
  const rec = await recorder.start(channel, { title: 'Short', until: began + 1200 })
  await sleep(600)
  assert.equal(recorder.isActive(rec.id), true)
  while (recorder.isActive(rec.id) && Date.now() - began < 5000) await sleep(50)
  const took = Date.now() - began
  assert.ok(took >= 1100 && took < 2500, `after ${took} ms`)
  assert.equal((await saved(rec.id)).status, 'failed', 'with nothing in it, as nothing came')
})

test('the minutes somebody asks a recording to be are a sensible number, or it is said', () => {
  assert.deepEqual([undefined, null, 0, 30, '120', 0.5 * 60, 24 * 60].map(minutesAsked), [
    undefined, undefined, undefined, 30, 120, 30, 1440,
  ])
  for (const no of [-5, 0.2, 24 * 60 + 1, 1e9, Infinity, 'soon', {}, [1, 2]]) {
    assert.throws(() => minutesAsked(no), (e) => e.status === 400 && /between 1 minute and 24 hours/.test(e.message), String(no))
  }
})

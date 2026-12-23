// One unbroken stream out of broken ones (src/stream/stitch.ts): real MPEG-TS from ffmpeg, cut up the
// way providers do it, put back together, and looked at by ffprobe the way a player would.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const TS = 188
const dir = mkdtempSync(join(tmpdir(), 'bcr-stitch-'))
let Stitcher, whole, later, silent

/** `seconds` of picture and sound whose clock starts at `from` */
function broadcast (seconds, from = 0, extra = []) {
  const r = spawnSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=25',
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000',
    '-t',
    String(seconds),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '25',
    '-bf',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    ...extra,
    '-output_ts_offset',
    String(from),
    '-f',
    'mpegts',
    'pipe:1',
  ], { maxBuffer: 1 << 28 })
  assert.equal(r.status, 0, String(r.stderr))
  return r.stdout
}
const cut = (b, from, to) =>
  Buffer.from(b.subarray(Math.floor(b.length * from / TS) * TS, Math.floor(b.length * to / TS) * TS))

/** Sends pieces through, each on a connection of its own unless it says it isn't */
function stitch (pieces, { same = false, every = 5, fresh = false } = {}) {
  const changes = []
  let clock = 0
  const s = new Stitcher(() => clock)
  const out = []
  pieces.forEach((piece, i) => {
    if (i && !same) s.reconnected(fresh)
    // In the bites a network hands over
    for (let o = 0; o < piece.length; o += TS * 40) {
      clock += every
      out.push(Buffer.from(s.push(Uint8Array.from(piece.subarray(o, o + TS * 40)))))
      if (s.change) changes.push({ ...s.change, before: Buffer.concat(out.slice(0, -1)).length })
    }
  })
  return { bytes: Buffer.concat(out), changes, s }
}

/** Every packet's time, per stream, as ffprobe reads them; plus what it had to say about the file */
function look (bytes) {
  const file = join(dir, 'look.ts')
  writeFileSync(file, bytes)
  const r = spawnSync(
    'ffprobe',
    ['-v', 'warning', '-show_entries', 'packet=codec_type,dts_time,flags', '-of', 'csv=p=0', file],
    { encoding: 'utf8', maxBuffer: 1 << 28 }
  )
  const times = { video: [], audio: [] }
  for (const line of r.stdout.split('\n')) {
    const [type, t] = line.split(',')
    if (times[type] && t && t !== 'N/A') times[type].push(Number(t))
  }
  const steps = (list) => list.slice(1).map((t, i) => t - list[i])
  return {
    ...times,
    worst: { video: Math.max(...steps(times.video)), audio: Math.max(...steps(times.audio)) },
    back: Math.min(...steps(times.video), ...steps(times.audio)),
    says: r.stderr,
  }
}
const decodes = (bytes) =>
  spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-map', '0:v', '-f', 'null', '-'],
    { input: bytes, encoding: 'utf8', maxBuffer: 1 << 28 }
  ).stderr

before(async () => {
  const outfile = join(dir, 'stitch.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/stream/stitch.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
  })
  ;({ Stitcher } = await import(pathToFileURL(outfile)))
  whole = broadcast(12)
  later = broadcast(8, 5000)
  silent = broadcast(6, 12, ['-an'])
})
after(() => rmSync(dir, { recursive: true, force: true }))

test('a good stream goes through untouched', () => {
  const { bytes, changes, s } = stitch([whole])
  assert.equal(Buffer.compare(bytes, whole), 0)
  assert.equal(changes.length, 0)
  assert.equal(s.joins, 0)
})

test('a dropped connection, the provider starting a new clock: no hole, no step back', () => {
  const { bytes, changes } = stitch([cut(whole, 0, 0.6), later])
  const l = look(bytes)
  assert.ok(l.back > 0, `times only go up (${l.back})`)
  assert.ok(l.worst.video < 0.3 && l.worst.audio < 0.5, JSON.stringify(l.worst))
  const length = l.video.at(-1) - l.video[0]
  assert.ok(length > 14 && length < 15.6, `about 7 + 8 seconds (${length})`)
  assert.equal(changes.length, 0)
  // (the one picture the provider hung up in the middle of is the only one that is damaged)
  const bad = decodes(bytes).split('\n').filter(Boolean)
  assert.ok(bad.length <= 2, bad.join('\n'))
})

test('what the provider sends again is left out', () => {
  const { bytes } = stitch([cut(whole, 0, 0.7), cut(whole, 0.4, 1)])
  const l = look(bytes)
  assert.ok(l.back > 0)
  assert.ok(l.worst.video < 0.3, JSON.stringify(l.worst))
  const length = l.video.at(-1) - l.video[0]
  assert.ok(length > 11 && length < 12.3, `the whole twelve seconds, once (${length})`)
})

test('a stretch lost, in the same connection or over a reconnect: closed up', () => {
  for (const same of [true, false]) {
    const l = look(stitch([cut(whole, 0, 0.3), cut(whole, 0.72, 1)], { same }).bytes)
    assert.ok(l.back > 0, `same=${same}`)
    assert.ok(l.worst.video < 0.6, `same=${same} ${JSON.stringify(l.worst)}`)
  }
})

test('the clock starting over in the middle of a connection', () => {
  const l = look(stitch([later, cut(whole, 0, 0.5)], { same: true }).bytes)
  assert.ok(l.back > 0)
  assert.ok(l.worst.video < 0.5 && l.worst.audio < 0.5, JSON.stringify(l.worst))
})

test('the clock running over its end (every 26 hours)', () => {
  const l = look(stitch([broadcast(6, 2 ** 33 / 90000 - 3), broadcast(4, 100)]).bytes)
  assert.ok(l.worst.video < 0.3, JSON.stringify(l.worst))
})

test('a clock near its end is set back, as players stop where it starts over', () => {
  const top = 2 ** 33 / 90000
  for (const from of [top - 3, top - 5 * 3600]) {
    const { bytes, s } = stitch([broadcast(6, from)])
    const l = look(bytes)
    assert.ok(l.worst.video < 0.3 && l.worst.audio < 0.5, JSON.stringify(l.worst))
    // (it may be a while: half the way to the end is left)
    assert.ok(l.video[0] > 0 && l.video.at(-1) < top / 2 + 20, `from ${l.video[0]} to ${l.video.at(-1)}`)
    assert.equal(s.joins, 0)
  }
})

test('pictures that are announced but never come do not hold up the sound', () => {
  const soundOnly = (b) => {
    const keep = []
    for (let o = 0; o + TS <= b.length; o += TS) {
      if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) !== 0x100) keep.push(b.subarray(o, o + TS))
    }
    return Buffer.concat(keep)
  }
  const radio = soundOnly(whole)
  // (a new clock after a reconnect: it is the picture that says where things go on from, if there is one)
  const l = look(stitch([radio, soundOnly(broadcast(20, 5000))], { every: 1000 }).bytes)
  assert.ok(l.audio.length > look(radio).audio.length * 1.4, `${l.audio.length} pieces of sound`)
  assert.ok(l.back > 0)
})

test('what an ffmpeg of ours makes after another one is never taken for a repeat', () => {
  // The second one begins its clock a little before where the first one ended
  const { bytes } = stitch([whole, broadcast(6, 8)], { fresh: true })
  const l = look(bytes)
  const length = l.video.at(-1) - l.video[0]
  assert.ok(length > 17, `all of both (${length} s)`)
  assert.ok(l.back > 0 && l.worst.video < 0.3, JSON.stringify(l.worst))
})

test('the sound going away is a change players are told of', () => {
  const { bytes, changes } = stitch([whole, silent], { same: true })
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].streams.map((x) => x.codec), ['h264'])
  // A player that starts exactly there finds the new contents, and nothing of the old
  const rest = bytes.subarray(changes[0].before + changes[0].at)
  assert.equal(look(rest).audio.length, 0)
  assert.ok(look(rest).video.length > 100)
})

test('rubbish never throws', () => {
  const junk = Buffer.alloc(TS * 400)
  for (let i = 0; i < junk.length; i++) junk[i] = (i * 7919) % 251
  for (let o = 0; o < junk.length; o += TS) junk[o] = 0x47
  const { bytes } = stitch([cut(whole, 0, 0.3), junk, cut(whole, 0.3, 1)], { same: true })
  assert.ok(bytes.length > 0)
})

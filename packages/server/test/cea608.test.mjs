// Closed captions as television carries them (core/src/lib/cea608.ts), and finding them in a channel's pictures
// (stream/captions.ts): what is on the screen after each pair of bytes, for the ways broadcasters write them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-608-'))
const build = (from, to) => {
  buildSync({
    entryPoints: [join(root, from)], bundle: true, format: 'esm', platform: 'node', outfile: join(dir, to),
    logLevel: 'silent',
  })
  return import(pathToFileURL(join(dir, to)).href)
}
const { Cea608 } = await build('packages/core/src/lib/cea608.ts', 'cea608.mjs')
const { CaptionReader } = await build('packages/server/src/stream/captions.ts', 'captions.mjs')

/** Letters as pairs of bytes (an odd one out goes with a nought) */
const words = (text) => {
  const out = []
  for (let i = 0; i < text.length; i += 2) out.push([text.charCodeAt(i), text.charCodeAt(i + 1) || 0])
  return out
}
/** A command, as it is sent: twice */
const twice = (a, b) => [[a, b], [a, b]]
const RCL = twice(0x14, 0x20), EOC = twice(0x14, 0x2f), EDM = twice(0x14, 0x2c), ENM = twice(0x14, 0x2e)
const RU2 = twice(0x14, 0x25), CR = twice(0x14, 0x2d)
/** Row 15, no indent; row 14 */
const ROW15 = twice(0x14, 0x70), ROW14 = twice(0x14, 0x50)
const said = (pairs) => {
  const cc = new Cea608()
  return pairs.map(([a, b]) => cc.push(a, b)).filter((t) => t !== undefined)
}

test('pop-on: put together out of sight, shown at once, and taken away', () => {
  assert.deepEqual(said([
    ...RCL, ...ENM, ...ROW14, ...words('HELLO'), ...ROW15, ...words('THERE.'), ...EOC, ...EDM,
  ]), ['HELLO\nTHERE.', ''])
})

test('roll-up: lines appear as they are typed and scroll, two at a time', () => {
  const screens = said([
    ...RU2, ...ROW15, ...words('ONE'), ...CR, ...words('TWO'), ...CR, ...words('THREE'),
  ])
  assert.equal(screens.at(-1), 'TWO\nTHREE')
  assert.ok(screens.includes('ONE') && screens.includes('ONE\nTWO'))
  assert.ok(!screens.at(-1).includes('ONE'), 'the line above its window is gone')
})

test('letters with their own places, special ones, and an accent that replaces the letter before it', () => {
  // (0x2a is á here, not *; ♪ is 0x11 0x37; 0x12 0x21 puts É in place of the E typed for it)
  assert.equal(said([
    ...twice(0x14, 0x29), ...ROW15, [0x2a, 0], ...twice(0x11, 0x37), ...words('CAFE'), ...twice(0x12, 0x21),
  ]).at(-1), 'á♪CAFÉ')
})

test('the second caption channel, and bytes with their parity bit, are told apart', () => {
  // CC2's commands have another bit set (0x1c for 0x14): what follows is not for this screen
  assert.deepEqual(said([...twice(0x1c, 0x29), ...words('OTHER'), ...twice(0x14, 0x29), ...ROW15, ...words('MINE')]).at(-1), 'MINE')
  const parity = (b) => { let n = 0; for (let i = 0; i < 7; i++) n += (b >> i) & 1; return n % 2 ? b : b | 0x80 }
  const cc = new Cea608()
  let last
  for (const [a, b] of [...twice(0x14, 0x29), ...ROW15, ...words('OK')]) last = cc.push(parity(a), parity(b)) ?? last
  assert.equal(last, 'OK')
})

// ---------------------------------------------------------------- in a channel's pictures

/** An H.264 picture's caption message: the bytes a broadcaster puts with each picture */
function sei (pairs) {
  const data = [0xb5, 0x00, 0x31, 0x47, 0x41, 0x39, 0x34, 0x03, 0xc0 | pairs.length, 0xff]
  for (const [a, b] of pairs) data.push(0xfc, a, b)
  data.push(0xff)
  const body = [0x06, 0x04, data.length, ...data, 0x80]
  // (with the byte that keeps anything inside from looking like a start)
  const safe = []
  for (const b of body) {
    if (safe.length >= 2 && !safe.at(-1) && !safe.at(-2) && b <= 3) safe.push(3)
    safe.push(b)
  }
  return [0, 0, 1, ...safe]
}
/** A picture as MPEG-TS packets: its time, its caption bytes, and something for a picture */
function picture (pid, pts90, pairs, counter) {
  const p = (n, shift, mark) => ((Math.floor(n / 2 ** shift) & mark))
  const stamp = [0x21 | (p(pts90, 30, 7) << 1), p(pts90, 22, 0xff), 0x01 | (p(pts90, 15, 0x7f) << 1),
    p(pts90, 7, 0xff), 0x01 | ((pts90 & 0x7f) << 1)]
  const pes = [0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, ...stamp, ...sei(pairs), 0, 0, 1, 0x41, 0x9a, 0x00]
  const out = []
  for (let at = 0, first = true; at < pes.length; first = false) {
    const part = pes.slice(at, at + 184)
    at += part.length
    const fill = 184 - part.length
    const head = [0x47, (first ? 0x40 : 0) | (pid >> 8), pid & 0xff, (fill ? 0x30 : 0x10) | (counter.n++ & 0xf)]
    const stuffing = fill ? [fill - 1, ...(fill > 1 ? [0, ...Array(fill - 2).fill(0xff)] : [])] : []
    out.push(...head, ...stuffing, ...part)
  }
  return out
}

test('captions are found in a channel’s pictures, and put in the order the pictures are shown', () => {
  const pid = 0x100
  const counter = { n: 0 }
  const all = [...twice(0x14, 0x29), ...ROW15, ...words('IN ORDER')]
  // Pictures come in the order they are decoded, not shown: every second pair of them the other way round
  const order = all.map((pair, i) => ({ pair, pts: 90000 + i * 3003 }))
  for (let i = 1; i + 1 < order.length; i += 3) [order[i], order[i + 1]] = [order[i + 1], order[i]]
  const ts = Buffer.from(order.flatMap(({ pair, pts }) => picture(pid, pts, [pair], counter)))
  const reader = new CaptionReader(pid, 'h264')
  // (in pieces that end anywhere, as they are read from the buffer)
  const events = []
  for (let at = 0; at < ts.length; at += 1000) events.push(...reader.push(ts.subarray(at, at + 1000)))
  events.push(...reader.end())
  assert.equal(events.at(-1).text, 'IN ORDER')
  assert.ok(events.every((e, i) => !i || e.pts >= events[i - 1].pts), 'in the order of their times')
  assert.ok(Math.abs(events[0].pts - (1000 + 4 * 33.37)) < 40, `timed by the picture it came with: ${events[0].pts}`)
})

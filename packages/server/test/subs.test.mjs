// Which subtitles a film can be played with (stream/subs.ts): the files beside it and what their names say, and
// the order the player lists everything in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-subs-')), 'subs.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/stream/subs.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { sidecars, subsOf, cuesFrom } = await import(pathToFileURL(out).href)

test('the subtitle files beside a film, by their names', () => {
  const found = sidecars('/films/Heat (1995).mkv', [
    'Heat (1995).mkv', 'Heat (1995).srt', 'Heat (1995).en.srt', 'Heat (1995).fre.forced.srt',
    'Heat (1995).English.sdh.ass', 'heat (1995).ES.vtt', 'Heat (1995).nfo', 'Heat (1995).xyz.srt',
    'Heat (1995) trailer.srt', 'Heat 2.en.srt', 'Heat (1995).sub', 'Heat (1995).idx',
  ])
  assert.deepEqual(found.map((s) => [s.file, s.lang, s.forced, s.sdh]), [
    ['Heat (1995).English.sdh.ass', 'en', false, true],
    ['Heat (1995).en.srt', 'en', false, false],
    ['Heat (1995).fre.forced.srt', 'fr', true, false],
    ['Heat (1995).srt', undefined, false, false],
    ['Heat (1995).xyz.srt', undefined, false, false],
    ['heat (1995).ES.vtt', 'es', false, false],
  ])
  assert.deepEqual(sidecars('/films/Solo.mp4', ['Solo.mp4', 'Solo 2.srt', 'Solomon.en.srt']), [])
})

test('the order they are listed in: text tracks, files, then tracks that are pictures', () => {
  const media = { subs: [
    { codec: 'hdmv_pgs_subtitle', lang: 'eng', index: 3, text: false },
    { codec: 'subrip', lang: 'eng', title: 'English (SDH)', index: 4, text: true },
    { codec: 'subrip', lang: 'fre', index: 5, forced: true, text: true },
    { codec: 'eia_608', index: 6, text: false },
  ] }
  const all = subsOf(media, [{ file: '/films/x.de.srt', lang: 'de' }])
  assert.deepEqual(all.map((s) => [s.index ?? s.file, s.lang, !!s.picture, !!s.sdh, !!s.forced]), [
    [4, 'eng', false, true, false],
    [5, 'fre', false, false, true],
    ['/films/x.de.srt', 'de', false, false, false],
    [3, 'eng', true, false, false],
  ])
  assert.deepEqual(subsOf(undefined, []), [])
})

test('subtitles that are pictures are drawn into the picture, on the processor', async () => {
  const enc = join(dirname(out), 'encode.mjs')
  buildSync({
    entryPoints: [join(root, 'packages/server/src/stream/encode.ts')],
    bundle: true, format: 'esm', platform: 'node', outfile: enc, logLevel: 'silent',
  })
  const { videoEncodeArgs } = await import(pathToFileURL(enc).href)
  const video = { codec: 'h264', width: 1920, height: 800, interlaced: false }
  const plain = videoEncodeArgs({ hwaccel: 'none' }, '720p', { video })
  assert.equal(plain.map, undefined)
  assert.ok(plain.args.includes('-vf') && !plain.args.includes('-filter_complex'))
  const drawn = videoEncodeArgs({ hwaccel: 'none' }, '720p', { video, burn: 3 })
  assert.equal(drawn.map, '[v]')
  assert.equal(drawn.way, 'processor')
  const graph = drawn.args[drawn.args.indexOf('-filter_complex') + 1]
  // The subtitles at the picture's own size, over the picture, and only then made smaller
  assert.match(graph, /^\[0:3\]scale=1920:800\[s\];\[0:v:0\]null\[p\];\[p\]\[s\]overlay=eof_action=pass,scale=.*format=yuv420p\[v\]$/)
  assert.ok(!drawn.args.includes('-vf'))
  // Without a size to go by, and at the film's own size: still one picture out
  const bare = videoEncodeArgs({ hwaccel: 'none' }, undefined, { burn: 2 })
  assert.match(bare.args[bare.args.indexOf('-filter_complex') + 1], /^\[0:v:0\]\S*\[p\];\[p\]\[0:2\]overlay=eof_action=pass,format=yuv420p\[v\]$/)
})

test('subtitles of a film converted from a place on are counted from there', () => {
  const vtt = 'WEBVTT\n\n00:01.000 --> 00:04.000\nGone by then\n\n00:06.000 --> 00:09.000\nOn the screen\nstill\n\n'
    + '00:11.000 --> 00:14.000\nNext\n\n01:00:16.000 --> 01:00:19.500\nMuch later\n'
  const from = (by) => { const move = cuesFrom(by); return vtt.split('\n').map(move).filter((l) => l !== null).join('\n') }
  assert.equal(from(7), 'WEBVTT\n\n00:00.000 --> 00:02.000\nOn the screen\nstill\n\n'
    + '00:04.000 --> 00:07.000\nNext\n\n01:00:09.000 --> 01:00:12.500\nMuch later\n')
  assert.equal(from(0), vtt)
  assert.match(from(3610), /^WEBVTT\n\n00:06\.000 --> 00:09\.500\nMuch later\n$/)
})

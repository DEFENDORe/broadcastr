// The subtitles a provider's film gets a stretch at a time (player/vtt.ts): reading them, and telling apart those
// that come again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const built = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/player/vtt.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { parseVtt, cueKey } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64')
)

test('ffmpeg’s WebVTT: times and text, moved to where the stretch begins', () => {
  const text = 'WEBVTT\n\n00:01.500 --> 00:03.000\nHello there\n\n01:02:03.250 --> 01:02:05.000\n<i>Two</i>\nlines\n\n'
  assert.deepEqual(parseVtt(text), [
    { start: 1.5, end: 3, text: 'Hello there' },
    { start: 3723.25, end: 3725, text: '<i>Two</i>\nlines' },
  ])
  assert.deepEqual(parseVtt(text, 600).map((c) => c.start), [601.5, 4323.25])
})

test('what is no cue, or broke off, is left out', () => {
  assert.deepEqual(parseVtt('WEBVTT\n\nNOTE made by ffmpeg\n\n00:05.000 --> 00:04.000\nbackwards\n\n00:09.000 --> 00:1'), [])
  assert.deepEqual(parseVtt(''), [])
  assert.deepEqual(parseVtt('WEBVTT\r\n\r\n1\r\n00:00.000 --> 00:01.000\r\nNumbered\r\n'), [
    { start: 0, end: 1, text: 'Numbered' },
  ])
})

test('the same cue from two stretches is one', () => {
  const [a] = parseVtt('WEBVTT\n\n01:50.000 --> 01:52.000\nSame\n', -100)
  const [b] = parseVtt('WEBVTT\n\n01:50.000 --> 01:52.000\nSame\n\n01:55.000 --> 01:56.000\nNext\n', -100)
  assert.equal(cueKey(a), cueKey(b))
  assert.equal(a.start, 10)
})

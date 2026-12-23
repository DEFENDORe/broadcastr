// A TV remote's buttons (src/input/remoteKeys.ts): what each one stands for, and OK held down.

import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const out = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/input/remoteKeys.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { remoteButton, okFor, readKey, OK_HOLD, REPEATS } = await import(
  'data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text)
)

test('the shell says which button, and whether it went down or up', () => {
  assert.deepEqual(readKey('key:ok:down'), { name: 'ok', down: true })
  assert.deepEqual(readKey('key:channelup:up'), { name: 'channelup', down: false })
  assert.equal(readKey('back'), null)
  assert.equal(readKey('key:ok'), null)
  assert.equal(readKey('key:OK:down'), null)
  assert.equal(readKey('key:ok:down:extra'), null)
})

test('a remote button is a controller button', () => {
  assert.equal(remoteButton('up', false), 'ArrowUp')
  assert.equal(remoteButton('right', true), 'ArrowRight')
  assert.equal(remoteButton('playpause', true), 'MediaPlayPause')
  assert.equal(remoteButton('info', false), 'i')
  assert.equal(remoteButton('volumeup', false), null, 'the TV keeps its own')
})

test('the channel buttons change channel while something plays, and page through lists otherwise', () => {
  assert.equal(remoteButton('channelup', true), 'ChannelUp')
  assert.equal(remoteButton('channeldown', true), 'ChannelDown')
  assert.equal(remoteButton('channelup', false), 'PageUp')
  assert.equal(remoteButton('channeldown', false), 'PageDown')
  assert.equal(remoteButton('lastchannel', true), 'LastChannel')
})

test('OK let go of quickly is OK; held, it is what you can do with this', () => {
  assert.equal(okFor(80), 'Enter')
  assert.equal(okFor(OK_HOLD - 1), 'Enter')
  assert.equal(okFor(OK_HOLD), 'i')
  assert.ok(OK_HOLD >= 400 && OK_HOLD <= 700, 'long enough not to happen by accident, short enough not to feel stuck')
})

test('held, the arrows and seeking repeat; the rest are one press', () => {
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'MediaRewind', 'MediaFastForward']) {
    assert.ok(REPEATS.has(key), key)
  }
  for (const key of ['Enter', 'ChannelUp', 'MediaPlayPause', 'i']) assert.ok(!REPEATS.has(key), key)
})

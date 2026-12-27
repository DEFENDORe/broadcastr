// A channel that was only just opened: the player reads along from its first byte (player/remoteSources.ts), hands on
// what comes at once (player/TsPlayback.ts), and knows by then what is in it and what time it is from.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, wait } from './pretendPage.mjs'

const { RemoteTunerSource, TsPlayback } = await load(`
  export { RemoteTunerSource } from './player/remoteSources'
  export { TsPlayback } from './player/TsPlayback'
`)

const status = (over) => ({
  id: 't', status: 'connecting', start: 0, total: 0, startTime: 5000, lastDataAt: 0, bitrate: 0, index: [],
  discontinuities: [], reconnects: 0, media: {}, ...over,
})
const OPEN = status({
  status: 'live', total: 188_000, lastDataAt: 9000, bitrate: 375_000, index: [[8000, 0], [9000, 188_000]],
  media: { videoCodec: 'hevc' },
})

/** A channel of which nothing has come yet; `send` lets some of it come */
function opening () {
  let ctrl
  const asked = []
  const body = new ReadableStream({ start (c) { ctrl = c } })
  let now = status()
  globalThis.fetch = async (url) => {
    asked.push(String(url).replace(/^.*\/api\/tuners\/t/, ''))
    if (/\/stream/.test(url)) return new Response(body, { headers: { 'x-start-offset': '0' } })
    return new Response(JSON.stringify(now), { headers: { 'content-type': 'application/json' } })
  }
  const src = new RemoteTunerSource('t', 'v', status())
  return { src, asked, send: (n, then = OPEN) => { now = then; ctrl.enqueue(new Uint8Array(n).fill(0x47)) } }
}

/** The library, as far as its loader is concerned: what is handed to it, and what it was told */
function library () {
  const got = { sizes: [], config: null }
  const lib = {
    BaseLoader: class {}, LoaderStatus: {}, Events: {}, ErrorTypes: {},
    createPlayer: (_ds, config) => {
      got.config = config
      let loader
      return {
        on () {}, attachMediaElement () {}, pause () {}, unload () { loader?.abort() }, detachMediaElement () {}, destroy () {},
        load () {
          loader = new config.customLoader()
          loader._onDataArrival = (part) => got.sizes.push(part.byteLength)
          void loader.open({}, { from: 0 })
        },
      }
    },
  }
  return { lib, got }
}
const events = { onError () {}, onRestart () {}, onEnded () {} }

test('what comes first is handed on at once, however little, once it is known what is in it', async () => {
  const { src, asked, send } = opening()
  const { lib, got } = library()
  let known
  src.on('status', () => { if (src.media.videoCodec) known ??= got.sizes.length })
  const video = document.createElement('video')
  const ts = new TsPlayback(lib, video, src, 0, events)
  await wait(20)
  assert.ok(asked.some((a) => a.startsWith('/stream?offset=0')), 'it listens before there is anything')
  assert.equal(ts.playheadTime > 0, true)
  send(1880)
  await wait(30)
  assert.deepEqual(got.sizes, [1880])
  assert.equal(known, 0, 'a picture this browser cannot show is heard of before it is tried')
  assert.equal(got.config.enableStashBuffer, false, 'nor does the library gather it first')
  video.ranges = [[0, 1]]
  video.dispatchEvent(new Event('playing'))
  assert.equal(ts.playheadTime, 8000, 'the time is the server\'s, though it was not known when this began')
  ts.destroy()
  await src.close()
})

test('with enough in hand, small pieces are gathered for a moment', async () => {
  const { src, send } = opening()
  const { lib, got } = library()
  const video = document.createElement('video')
  const ts = new TsPlayback(lib, video, src, 0, events)
  await wait(20)
  send(1880)
  await wait(20)
  video.ranges = [[0, 3]]
  video.dispatchEvent(new Event('playing'))
  send(1880)
  await wait(20)
  const before = got.sizes.length
  send(1880)
  await wait(30)
  assert.equal(got.sizes.length, before, 'not yet')
  await wait(150)
  assert.equal(got.sizes.reduce((a, b) => a + b, 0), 3 * 1880, 'and nothing is lost')
  ts.destroy()
  await src.close()
})

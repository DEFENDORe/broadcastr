// MPEG-TS taken apart on a thread of its own (src/player/tsTransmuxer.ts on the page, tsWorker.ts on the thread), with
// the real library between them and a pretend thread: what is said to it is copied, as it is to a real one.

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

// (the library keeps timers going for a stream that is live)
after(() => setTimeout(() => process.exit(), 50))

const src = fileURLToPath(new URL('../src/player', import.meta.url))
const events = {
  name: 'events',
  setup (b) {
    b.onResolve({ filter: /^events$/ }, () => ({ path: 'events', namespace: 'shim' }))
    b.onLoad({ filter: /.*/, namespace: 'shim' }, () => ({ contents: `export { default } from 'node:events'`, resolveDir: src }))
  },
}
const build = async (contents, platform, format) => (await esbuild.build({
  stdin: { contents, resolveDir: src, loader: 'ts' },
  bundle: true, write: false, format, platform, logLevel: 'error', plugins: [events],
  define: { __BUILD_ID__: '"x"', __VERSION__: '""' },
})).outputFiles[0].text
const onThread = await build(`import './tsWorker'`, 'node', 'cjs')

const threads = []
class Worker extends EventTarget {
  constructor () {
    super()
    threads.push(this)
    this.inside = new EventTarget()
    const say = (to, word) => queueMicrotask(() => {
      if (!this.ended) to.dispatchEvent(Object.assign(new Event('message'), { data: word }))
    })
    const self = Object.assign(this.inside, {
      navigator: { userAgent: 'chrome' }, setInterval, clearInterval, setTimeout, clearTimeout, postMessage: (word) => say(this, structuredClone(word)) })
    this.postMessage = (word) => say(this.inside, structuredClone(word))
    new Function('self', 'require', 'window', onThread)(self, () => ({ __esModule: true, default: Events }), self)
  }
  terminate () { this.ended = true }
}
const { default: Events } = await import('node:events')
Object.assign(globalThis, { Worker, window: globalThis, self: globalThis, document: { baseURI: 'http://x.test/' } })

const page = await import('data:text/javascript;base64,' + Buffer.from(await build(`
  export { default as Transmuxer } from './tsTransmuxer'
  export { startThread, thread } from './tsThread'
  export { createDefaultConfig } from 'mpegts.js/src/config.js'
`, 'node', 'esm')).toString('base64'))

const later = () => new Promise((r) => setTimeout(r, 20))
/** What reads for it, as TsPlayback has one: a test says itself what comes */
function playing () {
  const readers = []
  class Loader {
    working = false
    constructor () { readers.push(this) }
    isWorking () { return this.working }
    open (_source, range) { this.working = true; this.range = range }
    abort () { this.working = false; this.aborted = true }
    destroy () { this.destroyed = true }
  }
  const it = new page.Transmuxer({ type: 'mpegts', isLive: true, url: 'x' }, {
    ...page.createDefaultConfig(), customLoader: Loader, isLive: true, enableStashBuffer: false,
  })
  const said = []
  for (const name of ['demux_error', 'io_error', 'loading_complete']) it.on(name, (...args) => said.push([name, ...args]))
  return { it, readers, said }
}
const rubbish = () => new Uint8Array(188 * 20).fill(7).buffer

test('before there is a thread it is done on the page', async () => {
  const { it, readers, said } = playing()
  assert.equal(it.hasWorker(), false)
  it.open()
  assert.equal(readers.length, 1)
  readers[0].working = false
  readers[0].onError?.('Exception', { code: -1, msg: 'gone' })
  await later()
  assert.equal(said[0]?.[0], 'io_error')
  it.destroy()
})

test('with one, the page reads and the thread takes apart', async () => {
  await page.startThread()
  assert.ok(page.thread())
  const { it, readers, said } = playing()
  assert.equal(it.hasWorker(), true)
  it.open()
  await later()
  assert.equal(readers.length, 1)
  assert.ok(readers[0].working, 'it was asked to read')
  readers[0].onDataArrival(rubbish(), 0, 188 * 20)
  await later()
  assert.equal(said[0]?.[0], 'demux_error', 'what is no television is said to be none')
  it.destroy()
  await later()
  assert.ok(readers[0].destroyed)
})

test('closing it stops the reading, and what still comes is left alone', async () => {
  const { it, readers, said } = playing()
  it.open()
  await later()
  it.close()
  await later()
  assert.ok(readers[0].aborted)
  readers[0].onDataArrival(rubbish(), 0, 188 * 20)
  await later()
  assert.deepEqual(said, [])
  it.destroy()
})

test('two at once are kept apart', async () => {
  const a = playing(), b = playing()
  a.it.open()
  b.it.open()
  await later()
  a.readers[0].onDataArrival(rubbish(), 0, 188 * 20)
  await later()
  assert.equal(a.said.length, 1)
  assert.deepEqual(b.said, [])
  a.it.destroy()
  b.it.destroy()
})

test('a thread that breaks is said, and the next one does without', async () => {
  const { it, readers, said } = playing()
  it.open()
  await later()
  threads[0].dispatchEvent(new Event('error'))
  assert.equal(said[0]?.[0], 'demux_error')
  assert.ok(readers[0].aborted)
  assert.equal(page.thread(), null)
  assert.equal(playing().it.hasWorker(), false)
})

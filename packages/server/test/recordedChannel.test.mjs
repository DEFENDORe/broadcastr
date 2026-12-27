// A channel that is being recorded stays open when a lower quality of it, which somebody watched, is given up for
// whoever waits for a stream: a recording is no viewer, and it was cut for that.
// The real Tuners and limiter, with stand-ins for what fetches and converts (nothing leaves this machine).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src/')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-recorded-'))
mkdirSync(join(dir, 'buffers'))
after(() => rmSync(dir, { recursive: true, force: true }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// (in place of stream/inputs.ts: nothing is fetched, and there is no ffmpeg)
const inputs = join(dir, 'inputs.mjs')
writeFileSync(inputs, `
export class HttpTsInput { describe = 'fake'; start () {} stop () {} }
export class FfmpegInput extends HttpTsInput {}
export class DerivedInput {
  describe = 'fake transcode'
  constructor (parent, profile) { this.parent = parent; this.profile = profile }
  start () { this.parent.streamOpened('derived:' + this.profile, { userName: 'transcode ' + this.profile }) }
  stop () { this.parent.removeViewer('derived:' + this.profile) }
}`)
const fake = { name: 'fake-inputs', setup: (b) => b.onResolve({ filter: /^\.\/inputs$/ }, () => ({ path: inputs })) }
async function bundle (file, plugins = []) {
  const outfile = join(dir, file.replace(/\W/g, '-') + '.mjs')
  await build({
    entryPoints: [src + file], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent', plugins,
  })
  return import(pathToFileURL(outfile).href)
}
const { Tuners } = await bundle('stream/tuners.ts', [fake])
const { ConnectionLimiter } = await bundle('net/limiter.ts')

function server () {
  const app = {
    settings: {
      maxTranscodes: 2, timeshiftMinutes: 1, audioFix: 'off', tunerLingerSeconds: 20, userAgent: 'x', hwaccel: 'none',
      recordingsPreempt: true,
    },
    paths: { buffers: join(dir, 'buffers') },
    // (a provider that allows one stream)
    limiter: new ConnectionLimiter(() => [1]),
    onSettings () {}, events: { send () {} }, log () {}, blockFor () {},
    source: () => ({ type: 'm3u', id: 's' }), auth: { user () {} },
  }
  return { app, tuners: new Tuners(app) }
}
const channel = (id) => ({ id: 's:' + id, name: id, sourceId: 's', group: 'g', url: `http://provider.invalid/${id}.ts` })

test('a lower quality given up for somebody who waits does not close the channel under its recording', async () => {
  const { tuners } = server()
  const root = await tuners.open(channel('x'), 'original', { recording: true, label: 'recording' })
  root.recordings.add('rec1')
  const smaller = await tuners.open(channel('x'), '720p', {})
  smaller.addViewer('v1', { userId: 'u', device: 'd' })
  // Something waits for the provider's one stream: another recording, which waits for a while
  let got
  void tuners.open(channel('z'), 'original', { recording: true, label: 'another' }).then((t) => { got = t }, (e) => { got = e })
  await sleep(60)
  smaller.removeViewer('v1')
  await sleep(300)
  assert.equal(root.closed, false, 'still recording')
  assert.equal(root.recordings.size, 1)
  assert.ok(!got?.channel, 'and whoever waits has not been handed its stream')
  for (const t of tuners.all()) t.close()
  tuners.closeAll()
})

test('with nothing recorded there, it is given up as before', async () => {
  const { tuners } = server()
  const root = await tuners.open(channel('x'), 'original', {})
  const smaller = await tuners.open(channel('x'), '720p', {})
  smaller.addViewer('v1', { userId: 'u', device: 'd' })
  let got
  void tuners.open(channel('z'), 'original', { recording: true, label: 'recording' }).then((t) => { got = t }, (e) => { got = e })
  await sleep(60)
  smaller.removeViewer('v1')
  await sleep(900)
  assert.equal(root.closed, true)
  assert.equal(got?.channel?.id, 's:z', 'and the recording that waited has the stream')
  for (const t of tuners.all()) t.close()
  tuners.closeAll()
})

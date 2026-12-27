// Channels opened, passed and refused in quick succession: an outside app that flicks through them on a provider with
// one stream, conversions asked for at the same moment, and which sound a channel is given to a browser with.
// The real Tuners, limiter and streamLive, with stand-ins for what fetches and converts (nothing leaves this machine).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src/')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-zap-'))
mkdirSync(join(dir, 'buffers'))
after(() => rmSync(dir, { recursive: true, force: true }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// (in place of stream/inputs.ts: nothing is fetched, and there is no ffmpeg. `begin` is ffmpeg starting.)
const inputs = join(dir, 'inputs.mjs')
writeFileSync(inputs, `
export class HttpTsInput { describe = 'fake'; start () {} stop () {} }
export class FfmpegInput extends HttpTsInput {}
export class DerivedInput {
  describe = 'fake transcode'
  constructor (parent, profile, settings, label, log, running) {
    Object.assign(this, { parent, profile, begin: running })
  }
  start () { this.parent.streamOpened('derived:' + this.profile, {}) }
  stop () { this.parent.removeViewer('derived:' + this.profile) }
}`)
const fake = { name: 'fake-inputs', setup: (b) => b.onResolve({ filter: /^\.\/inputs$/ }, () => ({ path: inputs })) }
async function bundle (file) {
  const outfile = join(dir, file.replace(/\W/g, '-') + '.mjs')
  await build({
    entryPoints: [src + file], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
    plugins: [fake],
  })
  return import(pathToFileURL(outfile).href)
}
const { Tuners } = await bundle('stream/tuners.ts')
const { ConnectionLimiter } = await bundle('net/limiter.ts')
const { streamLive } = await bundle('stream/live.ts')
const { parsePmt, soundNeedsFix } = await bundle('stream/ts.ts')

function server (streams = 1, maxTranscodes = 1) {
  const opened = []
  const app = {
    settings: {
      maxTranscodes, timeshiftMinutes: 1, audioFix: 'off', tunerLingerSeconds: 20, userAgent: 'x', hwaccel: 'none',
      recordingsPreempt: true,
    },
    paths: { buffers: join(dir, 'buffers') },
    limiter: new ConnectionLimiter(() => [streams]),
    onSettings () {}, events: { send () {} }, blockFor () {},
    log: (_level, line) => { if (line.startsWith('tuner opened')) opened.push(line.split(' ')[2]) },
    source: () => ({ type: 'm3u', id: 's' }),
  }
  return { tuners: new Tuners(app), opened, limiter: app.limiter }
}
const channel = (id) => ({ id: 's:' + id, name: id, sourceId: 's', group: 'g', url: `http://provider.invalid/${id}.ts` })

/** An answer to an outside app, which can leave */
class Answer extends EventEmitter {
  req = { method: 'GET' }
  destroyed = false
  writableEnded = false
  status = 0
  sent = 0
  writeHead (status) { this.status = status }
  write (chunk) { this.sent += chunk.length; return true }
  end () { this.writableEnded = true }
  leave () { this.destroyed = true; this.emit('close') }
}
function watch (tuners, id) {
  const res = new Answer()
  const asked = Date.now()
  let got
  const open = async (signal) => {
    got = await tuners.open(channel(id), 'original', { label: id, signal })
    got.at ??= Date.now()
    return got
  }
  const done = streamLive(
    res, open,
    { userId: 'u', userName: 'u', client: 'app' }
  ).then((began) => ({ began }), (error) => ({ error }))
  return { res, done, leave: () => res.leave(), took: () => got && got.at - asked, tuner: () => got }
}

test('an outside app that flicks past a channel does not wait for it, and it is never opened', async () => {
  const { tuners, opened } = server()
  const a = watch(tuners, 'A')
  await sleep(50)
  a.leave()
  await sleep(5)
  const b = watch(tuners, 'B')
  await sleep(100)
  b.leave()
  const c = watch(tuners, 'C')
  assert.deepEqual(await b.done, { began: null }, 'nobody was there any more: no fault')
  await sleep(1200)
  assert.ok(c.took() < 1000, `the last one begins after the usual pause (${c.took()} ms)`)
  assert.deepEqual(opened, ['A', 'C'])
  tuners.closeAll()
})

test('the next channel is asked for before the last connection is seen to end: asked for once more', async () => {
  const { tuners } = server()
  const a = watch(tuners, 'A')
  await sleep(50)
  const b = watch(tuners, 'B')
  await sleep(30)
  a.leave()
  await sleep(1700)
  assert.ok(b.took() > 0, 'it plays')
  tuners.closeAll()
})

test('a stream that somebody else really has is still refused, soon', async () => {
  const { tuners } = server()
  const a = watch(tuners, 'A')
  await sleep(50)
  const asked = Date.now()
  const { error } = await watch(tuners, 'B').done
  assert.equal(error?.code, 'connection_limit')
  assert.ok(Date.now() - asked < 1500)
  assert.ok(a.took() !== undefined && !a.res.writableEnded, 'who had it still has it')
  tuners.closeAll()
})

test('a channel that sends nothing is an error with the reason, not "200 OK" and nothing', async () => {
  const { tuners } = server(2)
  const dead = watch(tuners, 'dead')
  await sleep(20)
  assert.equal(dead.res.status, 0, 'nothing is said before something comes')
  dead.tuner().fail('Stream not available (HTTP 404).')
  const { error } = await dead.done
  assert.deepEqual([error?.status, error?.message], [503, 'Stream not available (HTTP 404).'])
  assert.deepEqual([dead.res.status, dead.res.writableEnded], [0, false], 'left for whoever answers with the error')
  // One that breaks off after it has played ends as it did
  const good = watch(tuners, 'good')
  await sleep(20)
  good.tuner().store(Buffer.alloc(188 * 10, 0x47))
  await sleep(20)
  assert.deepEqual([good.res.status, good.res.sent], [200, 1880])
  good.tuner().fail('The stream keeps dropping.')
  assert.ok((await good.done).began > 0)
  assert.ok(good.res.writableEnded)
  // Somebody who left before anything came has watched nothing
  const left = watch(tuners, 'left')
  await sleep(20)
  left.leave()
  assert.deepEqual(await left.done, { began: null })
  tuners.closeAll()
})

test('conversions asked for at once: no more than allowed, though none has started yet', async () => {
  const { tuners } = server(4, 1)
  const ask = (id, signal) => tuners.open(channel(id), '480p', { signal })
    .then((t) => { t.addViewer('v' + id, {}); return t }, (e) => e)
  const [a, b] = await Promise.all([ask('A'), ask('B')])
  assert.equal(a.profile, '480p')
  assert.match(b.message, /already transcoding 1 stream /)
  // Its ffmpeg runs: from here on that is what counts
  a.opts.input.begin()
  const c = await ask('C')
  assert.equal(c.profile, '480p')
  c.close()
  // One that ended before its ffmpeg ran is in nobody's way
  const d = await ask('D')
  assert.equal(d.profile, '480p')
  tuners.closeAll()
})

test('a conversion given up while its channel was waited for leaves no trace', async () => {
  const { tuners, limiter } = server(1, 1)
  const held = await limiter.acquire('s', 'a film', { kind: 'vod' })
  const ctrl = new AbortController()
  const gone = tuners.open(channel('A'), '480p', { signal: ctrl.signal }).catch((e) => e)
  await sleep(50)
  ctrl.abort()
  assert.equal((await gone).name, 'AbortError')
  held.release()
  const b = await tuners.open(channel('B'), '480p')
  assert.equal(b.profile, '480p')
  tuners.closeAll()
})

test('the id of an open channel can not be worked out', async () => {
  const { tuners } = server(2)
  const [a, b] = [await tuners.open(channel('A')), await tuners.open(channel('B'))]
  for (const t of [a, b]) assert.match(t.id, /^t[\w-]{12}$/)
  assert.notEqual(a.id.slice(0, 6), b.id.slice(0, 6))
  tuners.closeAll()
})

/** The two tables of a stream with these in it: [kind, language] */
function tables (tracks) {
  const packet = (pid, section) => {
    const p = Buffer.alloc(188, 0xff)
    p.set([0x47, 0x40 | pid >> 8, pid & 255, 0x10, 0, ...section])
    return p
  }
  const streams = tracks.flatMap(([type, lang], i) => {
    const about = lang ? [0x0a, 4, ...Buffer.from(lang), 0] : []
    return [type, 0xe1, i, 0xf0, about.length, ...about]
  })
  const pat = [0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xf0, 0, 0, 0, 0, 0]
  const pmt = [2, 0xb0, 13 + streams.length, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0, ...streams, 0, 0, 0, 0]
  return Buffer.concat([packet(0, pat), packet(0x1000, pmt), packet(0x1fff, [])])
}

test('sound is converted by the track the player takes, not by whether there is AAC somewhere', () => {
  const [H264, AAC, AC3, EAC3, MP2, DTS] = [0x1b, 0x0f, 0x81, 0x87, 0x03, 0x82]
  const fix = (...tracks) => soundNeedsFix(parsePmt(tables([[H264], ...tracks])))
  assert.deepEqual(parsePmt(tables([[H264], [AC3, 'eng']])).map((s) => s.lang), [undefined, 'eng'])
  assert.equal(fix([AAC]), false)
  assert.equal(fix([AAC], [AC3]), false)
  assert.equal(fix([AC3], [AAC]), true, 'Dolby first: the player takes that')
  assert.equal(fix([MP2], [AAC]), true)
  assert.equal(fix([AC3]), true)
  assert.equal(fix([EAC3]), true)
  assert.equal(fix([DTS], [EAC3]), true)
  assert.equal(fix([EAC3, 'eng'], [AAC, 'eng']), false, 'passed over for the same in AAC')
  assert.equal(fix([EAC3], [AAC]), false)
  assert.equal(fix([EAC3, 'eng'], [AAC, 'fre']), true, 'the first language stays the first')
  assert.equal(fix(), false)
})

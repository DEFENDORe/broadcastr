// Playing on when a provider, a player or the disk does something odd: a provider that counts a stream long after it
// has ended, one that answers with a page instead of a channel, a film broken off in the middle, two TVs on the same
// film, a TV that lost its power, a full disk, a recording in a format the player doesn't know.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9973
const SERVER = 7779
const TS = 188
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), 'bcr-steady-'))

let provider, server, cookie = '', channels = [], films = []
const files = {}
/** How often each address was asked for, what is open, and until when the provider says it is full */
const asked = new Map()
const open = new Set()
let full = 0

async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(50)
  }
}
const channel = (name) => channels.find((c) => c.name.startsWith(name))
const film = (name) => films.find((f) => f.name.startsWith(name))
const file = (name, more = '') => `${base}/api/vod/movie/${encodeURIComponent(film(name).id)}/${more}`
const tune = (name, more = {}) => api('POST', '/api/play', { kind: 'live', id: channel(name).id, ...more })
const PHONE = { video: ['h264', 'hevc', 'av1'], audio: ['aac'], containers: ['mp4'], hls: true }

function serve (req, res) {
  const url = new URL(req.url, 'http://x')
  const name = url.pathname.split('/').pop()
  asked.set(name, (asked.get(name) ?? 0) + 1)
  if (Date.now() < full) { res.writeHead(458).end(); return }
  open.add(res)
  res.on('close', () => open.delete(res))
  if (name === 'page.ts') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html>This channel is being maintained</html>')
    return
  }
  // (an address that looks like a channel's, and gives a playlist)
  if (name === 'list.ts') { res.end('#EXTM3U\n#EXT-X-TARGETDURATION:20\n#EXTINF:20,\npiece.ts\n'); return }
  if (name === 'piece.ts') { res.end(files['channel.ts']); return }
  if (name === 'channel.ts' || name === 'other.ts' || name === 'antique.ts') {
    const whole = files[name === 'other.ts' ? 'channel.ts' : name]
    // Ten seconds at once, then as it goes
    let o = Math.floor(whole.length / 2 / TS) * TS
    res.write(whole.subarray(0, o))
    const timer = setInterval(() => {
      const next = o + TS * 100
      res.write(whole.subarray(o, next))
      o = next >= whole.length ? 0 : next
    }, 100)
    res.on('close', () => clearInterval(timer))
    return
  }
  const it = files[name]
  if (!it) { res.writeHead(404).end(); return }
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  res.writeHead(206, {
    'content-type': 'video/mp4',
    'content-length': it.length - from,
    'content-range': `bytes ${from}-${it.length - 1}/${it.length}`,
  })
  if (name === 'broken.mp4') { res.write(it.subarray(from, from + 100_000), () => setTimeout(() => res.destroy(), 100)); return }
  if (name === 'shared.mp4') {
    res.write(it.subarray(from, from + 100_000))
    setTimeout(() => res.end(it.subarray(from + 100_000)), 1200)
    return
  }
  res.end(it.subarray(from))
}

/** One source file of the server, by itself. `stand`: what to use for node:fs. */
async function unit (source, stand) {
  const outfile = join(dir, source.replace(/\W/g, '-') + '.mjs')
  await build({
    entryPoints: [path(`../src/${source}`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
    plugins: stand
      ? [{
        name: 'stand-in',
        setup: (b) => { b.onResolve({ filter: /^node:fs$/ }, () => ({ path: pathToFileURL(stand).href, external: true })) },
      }]
      : [],
  })
  return import(pathToFileURL(outfile))
}

/**
 * A channel that is off air, asked for right after another one was closed: how long until that is said, and what.
 * (Begun at once and looked at in the end: it takes its time.)
 */
const offAir = (async () => {
  const { HttpTsInput } = await unit('stream/inputs.ts')
  const hangsUp = createServer((req, res) => res.destroy())
  await new Promise((r) => hangsUp.listen(0, '127.0.0.1', r))
  const began = Date.now()
  let times = 0
  const error = await new Promise((fatal) => {
    const input = new HttpTsInput(`http://127.0.0.1:${hangsUp.address().port}/off.ts`, () => 0, () => true)
    input.start({ connected () {}, data () {}, waiting () {}, reconnecting () { times++ }, fatal })
  })
  hangsUp.close()
  return { error, times, seconds: (Date.now() - began) / 1000 }
})()

before(async () => {
  if (skip) return
  const make = (name, ...more) => {
    const r = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=r=48000',
      '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50', '-c:a', 'aac',
      ...more, join(dir, name),
    ], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    files[name] = readFileSync(join(dir, name))
  }
  make('channel.ts')
  make('antique.ts', '-c:v', 'mpeg2video', '-b:v', '800k')
  make('broken.mp4', '-movflags', '+faststart')
  // A keyframe every ten seconds, as films have them
  make('far.mkv', '-g', '250', '-keyint_min', '250', '-sc_threshold', '0')
  make('old.avi', '-bf', '2', '-c:a', 'mp3')
  files['shared.mp4'] = files['broken.mp4']
  const at = `http://127.0.0.1:${PROVIDER}`
  const live = (name, file, more = '') => `#EXTINF:-1 group-title="Live"${more},${name}\n${at}/live/u/p/${file}\n`
  const movie = (name, file) => `#EXTINF:-1 group-title="Movies",${name} Film (2001)\n${at}/movie/u/p/${file}\n`
  const archive = ' catchup="append" catchup-days="3" catchup-source="?utc={utc}"'
  const list = '#EXTM3U\n' + live('Page', 'page.ts') + live('Listed', 'list.ts') + live('Other', 'other.ts')
    + live('Steady', 'channel.ts', archive) + live('Antique', 'antique.ts', archive)
    + movie('Broken', 'broken.mp4') + movie('Shared', 'shared.mp4') + movie('Far', 'far.mkv') + movie('Old', 'old.avi')
    + movie('Gone', 'gone.mp4')
  provider = createServer((req, res) => { if (req.url === '/list.m3u') res.end(list); else serve(req, res) })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  mkdirSync(join(dir, 'data'), { recursive: true })
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server is up', () => fetch(base + '/api/status').then((r) => r.ok))
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', { tunerLingerSeconds: 1 })
  await api('POST', '/api/sources', {
    name: 'Odd', type: 'm3u', enabled: true, url: `${at}/list.m3u`, proxy: 'off', refresh: true, maxConnections: 2,
  })
  films = await until('the films are in', async () => {
    const all = await api('GET', '/api/vod?kind=movie')
    return all.length === 5 && all
  })
  channels = await api('GET', '/api/channels?group=all')
})

after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

test('a page instead of a channel: said so, and not asked for over and over', { skip }, async () => {
  const { tuner } = await tune('Page')
  const gone = await until('it gives up', () => api('GET', `/api/tuners/${tuner.id}`).then(() => null, (e) => e), 12_000)
  assert.match(gone.message, /sent no video/)
  assert.ok(asked.get('page.ts') <= 5, `asked ${asked.get('page.ts')} times`)
})

test('a playlist where a channel was expected plays', { skip }, async () => {
  const { tuner, viewer } = await tune('Listed')
  await until('something comes', async () => (await api('GET', `/api/tuners/${tuner.id}`)).total > 100_000)
  await api('DELETE', `/api/tuners/${tuner.id}/viewers/${viewer}`)
})

test('a provider that still counts the last stream: the player is told, and then it plays', { skip }, async () => {
  full = Date.now() + 5000
  // On an iPhone, which can only wait for its playlist, and looks at the channel meanwhile
  const plan = await tune('Other', { caps: PHONE, lane: 'phone' })
  const list = fetch(base + plan.url, { headers: { cookie } }).then(async (r) => ({ status: r.status, text: await r.text() }))
  const look = () => api('GET', `/api/tuners/${plan.tuner}`)
  await until('it says so', async () => (await look()).waiting, 6000)
  const { status, text } = await list
  assert.equal(status, 200, text)
  assert.match(text, /#EXTINF/)
  assert.ok(!(await look()).waiting)
  await api('POST', '/api/hls/stop', { lane: 'phone' })
})

test('a film broken off in the middle is not passed off as the whole', { skip }, async () => {
  const r = await fetch(file('Broken', 'file'), { headers: { cookie } })
  assert.equal(Number(r.headers.get('content-length')), files['broken.mp4'].length)
  await assert.rejects(r.arrayBuffer(), 'the browser notices, and asks for the rest')
})

test('a film the provider no longer has: the player learns why', { skip }, async () => {
  assert.equal((await fetch(file('Gone', 'file'), { headers: { cookie } })).status, 404)
  const { why } = await api('POST', '/api/play/problem', { what: 'stopped', kind: 'movie', id: film('Gone').id })
  assert.match(why, /doesn't have the file/)
})

test('two TVs on the same film do not cut each other off', { skip }, async () => {
  const on = (lane) => fetch(file('Shared', `file?lane=${lane}`), { headers: { cookie } }).then((r) => r.arrayBuffer())
  const [a, b] = await Promise.all([on('one'), on('two')])
  assert.equal(a.byteLength, files['shared.mp4'].length)
  assert.equal(b.byteLength, a.byteLength)
})

/** What an iPhone is given of a film: how long each piece is, in seconds */
async function pieces (name, how) {
  const r = await fetch(file(name, `hls/index.m3u8?${how}&lane=p`), { headers: { cookie } })
  assert.equal(r.status, 200, await r.clone().text())
  const list = await until('all of it', async () => {
    const text = await (await fetch(file(name, `hls/index.m3u8?${how}&lane=p`), { headers: { cookie } })).text()
    return text.includes('#EXT-X-ENDLIST') && text
  })
  await api('POST', '/api/hls/stop', { lane: 'p' })
  return [...list.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]))
}

test('an iPhone gets a film in short pieces, however far apart its keyframes are', { skip }, async () => {
  for (const how of ['mode=remux', 'mode=transcode&q=480p']) {
    const all = await pieces('Far', how)
    assert.ok(Math.max(...all) < 3, `${how}: ${all}`)
    const long = all.reduce((a, x) => a + x, 0)
    assert.ok(Math.abs(long - 20) < 1, `${how}: ${long} s in all`)
  }
})

test('an AVI with pictures out of order can be repackaged', { skip }, async () => {
  const r = await fetch(file('Old', 'stream?mode=remux&t=0'), { headers: { cookie } })
  assert.equal(r.status, 200)
  const out = join(dir, 'old.mp4')
  writeFileSync(out, Buffer.from(await r.arrayBuffer()))
  const said = spawnSync('ffprobe', [
    '-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets',
    '-of', 'csv=p=0', out,
  ], { encoding: 'utf8' })
  assert.ok(Number(said.stdout) > 480, `${said.stdout} pictures of 500 ${said.stderr}`)
})

test('repackaging is no help when it is the picture that can not be played', { skip }, async () => {
  const ask = (caps, more) => api('POST', '/api/play', { kind: 'movie', id: film('Far').id, caps, ...more })
  const caps = { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false }
  assert.equal((await ask(caps, { force: 'remux' })).mode, 'remux')
  assert.equal((await ask({ ...caps, video: ['vp9'] }, { force: 'remux' })).mode, 'transcode')
})

test('skipping on in catch-up before the last skip got its stream', { skip }, async () => {
  const stop = Math.floor(Date.now() / 60_000) * 60_000 - 3600_000
  /** A player (`lane`) asks for the programme from some minute on. What it gets, and how it stops. */
  const ask = async (lane, minute) => {
    const plan = await api('POST', '/api/play', {
      kind: 'catchup', id: channel('Steady').id, start: stop - 1800_000, stop, lane,
      from: stop - 1800_000 + minute * 60_000,
      caps: { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false },
    })
    const r = await fetch(base + plan.url, { headers: { cookie } })
    const { value } = await r.body.getReader().read()
    return { status: r.status, bytes: value?.length ?? 0 }
  }
  // Both streams are in use, for a moment: both skips have to wait
  for (const lane of ['one', 'two']) assert.equal((await ask(lane, 0)).status, 200)
  const first = ask('tv', 0).catch(() => undefined)
  await sleep(200)
  const second = ask('tv', 10)
  await sleep(200)
  await api('POST', '/api/hls/stop', { lane: 'one' })
  const { status, bytes } = await second
  assert.equal(status, 200, 'the last one plays')
  assert.ok(bytes > 0)
  await first
  for (const lane of ['two', 'tv']) await api('POST', '/api/hls/stop', { lane })
})

test('a recording or catch-up in a format the player does not know is converted for it', { skip }, async () => {
  const caps = { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false }
  const ask = (more) => api('POST', '/api/play', { caps, lane: 'old', ...more })
  /** What the picture of the first 200 kB is made of */
  const codecAt = async (url) => {
    const reading = new AbortController()
    const r = await fetch(base + url, { headers: { cookie }, signal: reading.signal })
    assert.equal(r.status, 200)
    const parts = []
    let size = 0
    for await (const part of r.body) { parts.push(part); if ((size += part.length) > 200_000) break }
    reading.abort()
    writeFileSync(join(dir, 'got.mp4'), Buffer.concat(parts))
    return spawnSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', join(dir, 'got.mp4'),
    ], { encoding: 'utf8' }).stdout.trim()
  }
  const get = async () => (await api('GET', '/api/recordings')).find((r) => r.id === id)
  const { id } = await api('POST', '/api/recordings/start', { channelId: channel('Antique').id, minutes: 5 })
  await until('something in it', async () => (await get())?.size > 500_000)
  await api('POST', `/api/recordings/${id}/stop`)
  await until('finished', async () => (await get()).status === 'done')

  const plan = await ask({ kind: 'recording', id })
  assert.deepEqual([plan.type, plan.mode], ['stream', 'transcode'])
  assert.ok(plan.duration > 1)
  assert.equal(await codecAt(plan.url + '&t=0'), 'h264')
  assert.equal((await ask({ kind: 'recording', id, caps: { ...caps, video: ['mpeg2video'] } })).type, 'recording')
  assert.match((await ask({ kind: 'recording', id, caps: PHONE })).url, /\.m3u8\?mode=transcode$/)

  // (what is in an archive isn't known beforehand: the player finds out, and says so)
  const stop = Math.floor(Date.now() / 60_000) * 60_000 - 3600_000
  const past = { kind: 'catchup', id: channel('Antique').id, start: stop - 1800_000, stop, from: stop - 1800_000 }
  assert.equal((await ask(past)).type, 'ts')
  const other = await ask({ ...past, force: 'transcode' })
  assert.deepEqual([other.type, other.mode, other.duration], ['stream', 'transcode', 1800])
  assert.equal(await codecAt(other.url + '&t=0'), 'h264')
  await assert.rejects(api('GET', other.url.replace(/&s=[^&]+/, '&s=x')), { status: 403 })
})

test('who is on a channel: one that moves on within it stays, one that lost its power goes', async () => {
  const { Tuner } = await unit('stream/tuner.ts')
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 })
  try {
    let closed = false
    const t = new Tuner({
      id: 't1', channel: { id: 'c', name: 'C' }, sourceId: 's', profile: 'original', label: 'C',
      input: { describe: '', start () {}, stop () {} }, bufferDir: dir, bufferBytes: 1, audioFix: 'off',
      onClose: () => { closed = true },
    })
    // (second by second: all at once is what a computer that slept looks like)
    const pass = (seconds) => { for (let i = 0; i < seconds; i++) mock.timers.tick(1000) }
    const alive = (seconds) => { for (let i = 0; i < seconds; i++) { t.polled('tv', {}); mock.timers.tick(1000) } }
    // It rewinds: the next connection is there before the last one has gone, or a moment after it
    t.polled('tv', {})
    t.streamOpened('tv', {})
    t.streamOpened('tv', {})
    t.streamLeft('tv')
    assert.equal(t.viewerCount, 1)
    t.streamLeft('tv')
    alive(2)
    t.streamOpened('tv', {})
    alive(60)
    assert.equal(t.viewerCount, 1)
    // The power goes: its connection stays open for ever, but it no longer asks how things are
    pass(60)
    assert.equal(t.viewerCount, 1, 'it may have been asleep for a moment')
    pass(25)
    assert.equal(t.viewerCount, 0)
    pass(30)
    assert.ok(closed, 'the provider gets its stream back')
    // Another player (VLC), which never asks: it is there as long as its connection is
    pass(5)
  } finally { mock.timers.reset() }
})

test('a full disk makes a channel keep less, not stop', async () => {
  const stand = join(dir, 'fs.mjs')
  writeFileSync(stand, `import fs from 'fs'
export const { closeSync, openSync, readSync, rmSync, ftruncateSync, statfsSync, statSync } = fs
export const writeSync = (fd, data, from, n, at) => {
  const room = globalThis.diskHolds - at
  if (room <= 0) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
  return fs.writeSync(fd, data, from, Math.min(n, room), at)
}`)
  const { RingBuffer } = await unit('stream/ringbuffer.ts', stand)
  const piece = (n) => Buffer.alloc(TS * 5000, n)
  globalThis.diskHolds = TS * 70_300
  const ring = new RingBuffer(join(dir, 'ring'), TS * 200_000)
  for (let n = 1; n <= 40; n++) {
    ring.append(piece(n))
    assert.equal(ring.total, TS * 5000 * n)
    // Whatever it says it has is what came last
    for (const back of [1, 5, 13]) {
      if (n <= back) continue
      const { data } = ring.read(TS * 5000 * (n - back), TS * 5000)
      if (data) assert.ok(data.every((x) => x === n - back + 1), `piece ${n - back + 1} of ${n}`)
    }
    assert.ok(n < 12 || ring.total - ring.start >= TS * 60_000, 'and that is enough to play from')
  }
  ring.close()
  globalThis.diskHolds = TS * 2000
  const small = new RingBuffer(join(dir, 'small'), TS * 200_000)
  assert.throws(() => small.append(piece(1)), /no space/, 'too little to be of any use')
  small.close()
})

test('a channel that is off air right after another was closed: said before the player stops waiting', async () => {
  const { error, times, seconds } = await offAir
  assert.ok(error, 'it says why')
  assert.ok(seconds > 15 && seconds < 26, `after ${seconds} s`)
  assert.ok(times >= 5, `asked again ${times} times, as it might have been the last stream that was still counted`)
})

test('no answer at all is told apart from a channel that is gone: the player waits for the network', async () => {
  const { HttpTsInput } = await unit('stream/inputs.ts')
  const why = (port) => new Promise((resolve) => {
    new HttpTsInput(`http://127.0.0.1:${port}/one.ts`).start({
      connected () {}, data () {}, waiting () {}, reconnecting () {}, fatal: (error, code) => resolve({ error, code }),
    })
  })
  const gone = createServer((req, res) => { res.statusCode = 404; res.end() })
  await new Promise((r) => gone.listen(0, '127.0.0.1', r))
  const nobody = createServer()
  await new Promise((r) => nobody.listen(0, '127.0.0.1', r))
  const { port } = nobody.address()
  await new Promise((r) => nobody.close(r))
  const [is404, away] = await Promise.all([why(gone.address().port), why(port)])
  gone.close()
  assert.equal(is404.code, undefined, is404.error)
  assert.equal(away.code, 'unreachable', away.error)
})

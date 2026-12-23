// Films from a provider that means it when it says one stream: a second connection is refused for as
// long as the first is open. ffmpeg opens the next one before it lets go of the last, so it must not
// fetch a film by itself: no film began anywhere but at its start, nor did one with its index at the end.
// And what it reads every time it starts is remembered, so a skip asks the provider for one place only.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { soundApart } from './apart.mjs'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9965
const SERVER = 7773
const LENGTH = 40
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let provider, server, dir, cookie = '', films = []
const files = {}
/** What is open on the provider, how long it counts a closed connection, and how it behaves */
const open = new Set()
let source, apart
let hungUpAt = 0, hasty = 0, lingers = 0, breaks = 0, refuses = 'full', served = 0, refusals = 0, most = 0
/** Until when it refuses everything, having been asked before it noticed that the last one had hung up */
let locked = 0
/** How a provider says no to a connection too many. Some of it looks like a film. */
const NO = {
  full: (res) => { res.writeHead(458); res.end('Max connections reached') },
  drops: (res) => res.destroy(),
  missing: (res) => { res.writeHead(404); res.end() },
  nothing: (res) => { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end() },
  page: (res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>Too many connections</p>') },
  elsewhere: (res) => { res.writeHead(302, { location: '/notice' }); res.end() },
}

/** Those that don't look like a refusal */
const ODD_ONES = ['missing', 'nothing', 'page', 'elsewhere']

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
const id = (name) => films.find((f) => f.name.startsWith(name)).id
const address = (name, what) => `${base}/api/vod/movie/${encodeURIComponent(id(name))}/${what}`

/** Play is pressed */
const press = (name) => api('POST', '/api/play', { kind: 'movie', id: id(name) })

/** How long the picture and the sound of what came are, in seconds */
function lengths (file) {
  const r = spawnSync('ffprobe', [
    '-v', 'error', '-show_entries', 'packet=codec_type,pts_time', '-of', 'csv=p=0', file,
  ], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const of = (kind) => {
    const t = r.stdout.split('\n').filter((l) => l.startsWith(kind)).map((l) => Number(l.split(',')[1]))
    return t.length ? Math.max(...t) - Math.min(...t) : 0
  }
  return { video: of('video'), audio: of('audio') }
}
async function stream (name, how) {
  const r = await fetch(address(name, 'stream?' + how), { headers: { cookie } })
  const came = Buffer.from(await r.arrayBuffer())
  assert.equal(r.status, 200, came.toString('utf8', 0, 300))
  const file = join(dir, 'came.mp4')
  writeFileSync(file, came)
  return lengths(file)
}
/** The whole picture, as it was copied, in one number */
const picture = (file) => {
  const r = spawnSync('ffmpeg', [
    '-v', 'error', '-i', file, '-map', '0:v', '-c', 'copy', '-bsf:v', 'h264_mp4toannexb', '-f', 'hash', '-',
  ], { encoding: 'utf8' })
  assert.equal(r.stderr, '')
  return r.stdout
}
/** It goes from `t` to the end (a copied picture begins at a keyframe near it) */
function goesOnFrom (t, came, what) {
  for (const kind of ['video', 'audio']) {
    const s = came[kind]
    assert.ok(Math.abs(s - (LENGTH - t)) < 2.5, `${what}: ${s.toFixed(1)} s of ${kind} from ${t} s on`)
  }
}

/** Every place that was asked for, in order: which it was is what a count that is too high doesn't say */
const places = []
function serve (req, res) {
  const name = req.url.split('/').pop()
  // (some take the two for one stream too many then, and refuse everything for minutes)
  if (Date.now() - hungUpAt < 400) hasty++
  const film = files[name]
  if (name === 'list.mp4') {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
    res.end('#EXTM3U\n#EXT-X-TARGETDURATION:40\n#EXTINF:40,\npiece.ts\n#EXT-X-ENDLIST\n')
    return
  }
  if (req.url === '/notice') { NO.page(res); return }
  if (name === 'gone.mp4') { served++; NO.nothing(res); return }
  if (open.size || Date.now() < locked) {
    if (name === 'portions.mp4') locked = Date.now() + 15_000
    refusals++
    NO[refuses](res)
    return
  }
  served++
  places.push(`${name} ${req.headers.range ?? 'all of it'}`)
  open.add(res)
  most = Math.max(most, open.size)
  /** When the next portion is due: what notices a hang-up, where a film is sent that way */
  let due = 0
  res.on('close', () => {
    hungUpAt = Date.now()
    setTimeout(() => open.delete(res), due ? due - Date.now() + 100 : lingers).unref()
  })
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  const head = {
    'content-type': name.endsWith('mkv') ? 'video/x-matroska' : 'video/mp4',
    'accept-ranges': 'bytes',
    'content-length': film.length - from,
    'content-range': `bytes ${from}-${film.length - 1}/${film.length}`,
  }
  // (a header no browser would take, nor Node: ffmpeg doesn't mind)
  if (name === 'odd.mp4') {
    const lines = Object.entries(head).map(([k, v]) => `${k}: ${v}\r\n`).join('')
    res.socket.write(`HTTP/1.1 206 Partial Content\r\nnot a header: x\r\nconnection: close\r\n${lines}\r\n`)
    res.socket.end(film.subarray(from))
    return
  }
  res.writeHead(206, head)
  // (little faster than it plays, a portion a second)
  if (name === 'portions.mp4') {
    let at = from
    const portion = () => {
      if (res.destroyed) return
      res.write(film.subarray(at, at += 1_200_000))
      due = Date.now() + 1000
      if (at < film.length) setTimeout(portion, 1000); else res.end()
    }
    portion()
    return
  }
  // (so much at once, and then nothing for as long as anybody stays: a film ffmpeg isn't soon through with)
  if (['slow.mp4', 'chapters.mp4'].includes(name)) { res.write(film.subarray(from, from + 11_000_000)); return }
  if (!breaks) { res.end(film.subarray(from)); return }
  // The connection is lost in the middle of the film
  breaks--
  const part = film.subarray(from, from + Math.round((film.length - from) / 3))
  res.write(part, () => setTimeout(() => res.destroy(), 100))
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-onestream-'))
  const make = (name, ...more) => {
    const r = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=r=48000',
      '-t', String(LENGTH), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50',
      // (larger than what is remembered of a film)
      '-b:v', '6M', '-minrate', '6M', '-maxrate', '6M', '-bufsize', '6M', '-x264-params', 'nal-hrd=cbr',
      '-c:a', 'aac', ...more, join(dir, name),
    ], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    files[name] = readFileSync(join(dir, name))
  }
  make('front.mp4', '-movflags', '+faststart')
  make('shorter.mp4', '-t', '30')
  make('end.mp4')
  make('film.mkv')
  make('piece.ts')
  files['odd.mp4'] = files['slow.mp4'] = files['front.mp4']
  const parts = join(dir, 'chapters.txt')
  const part = (from, to) => `[CHAPTER]\nTIMEBASE=1/1\nSTART=${from}\nEND=${to}\ntitle=Part\n`
  writeFileSync(parts, ';FFMETADATA1\n' + part(0, 20) + part(20, LENGTH))
  assert.equal(spawnSync('ffmpeg', [
    '-v', 'error', '-i', join(dir, 'front.mp4'), '-i', parts, '-map', '0', '-map_chapters', '1', '-c', 'copy',
    '-movflags', '+faststart', join(dir, 'chapters.mp4'),
  ]).status, 0)
  files['chapters.mp4'] = readFileSync(join(dir, 'chapters.mp4'))
  apart = soundApart(files['end.mp4'])
  files['apart.mp4'] = files['both.mp4'] = apart.film
  files['lingers.mp4'] = files['drops.mp4'] = files['index.mp4'] = files['shut.mp4'] = files['end.mp4']
  files['barred.mkv'] = files['film.mkv']
  files['broken.mp4'] = files['parts.mp4'] = files['skips.mp4'] = files['queue.mp4'] = files['breaks.mp4'] =
    files['portions.mp4'] = files['middle.mp4'] = files['front.mp4']
  for (const how of ODD_ONES) files[how + '.mp4'] = files['front.mp4']
  const names = {
    Front: 'front.mp4', End: 'end.mp4', Matroska: 'film.mkv', Odd: 'odd.mp4', Playlist: 'list.mp4',
    Lingers: 'lingers.mp4', Drops: 'drops.mp4', Slow: 'slow.mp4', Chapters: 'chapters.mp4', Gone: 'gone.mp4',
    // (each for a test that counts what is asked for: what another one read of a film is remembered)
    Index: 'index.mp4', Broken: 'broken.mp4', Parts: 'parts.mp4', Skips: 'skips.mp4',
    Queue: 'queue.mp4', Breaks: 'breaks.mp4', Apart: 'apart.mp4', Both: 'both.mp4', Portions: 'portions.mp4',
    Middle: 'middle.mp4', Shut: 'shut.mp4', Barred: 'barred.mkv',
  }
  for (const how of ODD_ONES) names['No ' + how] = how + '.mp4'
  const list = '#EXTM3U\n' + Object.entries(names)
    .map(([name, file]) =>
      `#EXTINF:-1 group-title="Movies",${name} Film (2001)\nhttp://127.0.0.1:${PROVIDER}/movie/u/p/${file}\n`).join('')
  provider = createServer((req, res) => { if (req.url === '/list.m3u') res.end(list); else serve(req, res) })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server is up', () => fetch(base + '/api/status').then((r) => r.ok))
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  // (what a provider does when it is asked: with a film kept on the disk it mostly isn't, see filmKept.test.mjs)
  await api('PATCH', '/api/admin/settings', { keepFilms: false })
  source = await api('POST', '/api/sources', {
    name: 'One stream', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`,
    proxy: 'off', refresh: true,
  })
  films = await until('the films are in', async () => {
    const all = await api('GET', '/api/vod?kind=movie')
    return all.length === Object.keys(names).length && all
  })
})

/** Saving a source's settings makes the server forget how long this provider needs between two connections */
const forget = () => api('POST', '/api/sources', source)

/** This player has closed its film. (A browser that only hangs up may be back: it has enough in hand for now.) */
const closed = (lane) => api('POST', '/api/hls/stop', { lane })

beforeEach(async () => {
  if (skip) return
  lingers = breaks = locked = 0
  refuses = 'full'
  await forget()
  for (const lane of ['b', 'two', '2']) await closed(lane)
  await until('nothing is open', async () => !open.size && (await api('GET', '/api/now')).sources[0].inUse === 0)
  served = refusals = most = hasty = hungUpAt = 0
})
/** Nothing may ask the provider moments after the last connection ended, whatever was done (but ffmpeg by itself) */
const byItself = /only ffmpeg can make sense|turns out to be a playlist/
afterEach((t) => {
  if (!byItself.test(t.name)) assert.equal(hasty, 0, `asked too soon ${hasty} times`)
})

after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

test('what is in a film is found out, also with its index at the end', { skip }, async () => {
  for (const name of ['End', 'Matroska']) {
    const plan = await press(name)
    assert.equal(plan.media?.video?.codec, 'h264', name)
    assert.ok(Math.abs(plan.media.duration - LENGTH) < 1, `${name}: ${plan.media.duration} s`)
  }
})

test('a film begins where it was left, converted and repackaged', { skip }, async () => {
  for (const name of ['Front', 'End', 'Matroska']) {
    for (const how of ['mode=transcode&q=480p', 'mode=remux']) {
      goesOnFrom(25, await stream(name, `${how}&t=25`), `${name}, ${how}`)
    }
  }
  assert.equal(most, 1, 'never two connections at once')
})

test('and on an iPhone', { skip }, async () => {
  for (const how of ['mode=transcode&q=480p', 'mode=remux']) {
    const r = await fetch(address('End', `hls/index.m3u8?${how}&t=25&lane=p`), { headers: { cookie } })
    const list = await r.text()
    assert.match(list, /#EXTINF/, `${how}: ${r.status} ${list.slice(0, 300)}`)
    const running = (await api('GET', '/api/now')).sessions.find((x) => x.itemId === id('End'))
    await api('POST', `/api/admin/sessions/${encodeURIComponent(running.id)}/stop`)
    await until('the provider is let go', () => !open.size)
    await press('End')
  }
})

/** An iPhone asks for a film from `t` seconds on: the addresses of the first pieces, if it gets any */
async function onPhone (name, t, signal) {
  const r = await fetch(address(name, `hls/index.m3u8?mode=remux&t=${t}&lane=phone`), { headers: { cookie }, signal })
  const text = await r.text()
  assert.equal(r.status, 200, text)
  return text.split('\n').filter((l) => l.startsWith('/api/hls/'))
}
const inUse = async () => (await api('GET', '/api/now')).sources[0].inUse

test('skipping on an iPhone: the last stream is closed before the next one asks for the connection', { skip }, async () => {
  const [first] = await onPhone('Slow', 0)
  // (what is remembered of it plays before the provider is asked for the rest)
  await until('the film is still being read', () => open.size === 1)
  assert.ok((await onPhone('Slow', 12)).length, 'the next one plays')
  assert.equal((await fetch(base + first, { headers: { cookie } })).status, 404, 'the last one is gone')
  assert.equal(most, 1)
  // Skipped again and again: only the last one counts, and those before it are not waited for
  const passed = [5, 8].map((t) => assert.rejects(onPhone('Slow', t), /409/))
  await sleep(100)
  assert.ok((await onPhone('Slow', 15)).length)
  await Promise.all(passed)
  // Asked twice at once, as Safari does: one stream, for both
  const [a, b] = await Promise.all([onPhone('Slow', 3), onPhone('Slow', 3)])
  assert.equal(a[0], b[0])
  // Closed while it waits: no stream is opened for nobody
  served = 0
  const left = new AbortController()
  const waits = assert.rejects(onPhone('Slow', 9, left.signal))
  await sleep(200)
  left.abort()
  await waits
  await until('the provider is let go', async () => !open.size && !await inUse())
  await sleep(1500)
  assert.equal(served, 0)
})

test('a film an iPhone has got all of leaves the connection to others', { skip }, async () => {
  const pieces = await onPhone('Front', 0)
  await until('the provider is let go', async () => !open.size && !await inUse())
  assert.equal((await fetch(base + pieces[0], { headers: { cookie } })).status, 200, 'and still plays')
  assert.ok((await onPhone('Front', 0)).length >= pieces.length)
  await api('POST', '/api/hls/stop', { lane: 'phone' })
  assert.equal((await fetch(base + pieces[0], { headers: { cookie } })).status, 404)
})

test('skipping on: the last stream is closed, the next one plays', { skip }, async () => {
  const left = new AbortController()
  const r = await fetch(address('End', 'stream?mode=remux&t=5&lane=1'), { headers: { cookie }, signal: left.signal })
  await r.body.getReader().read()
  left.abort()
  goesOnFrom(30, await stream('End', 'mode=remux&t=30&lane=1'), 'after a skip')
  await until('the provider is let go', () => !open.size)
})

test('a provider that counts a closed connection a while longer is asked again', { skip }, async () => {
  lingers = 900
  goesOnFrom(25, await stream('Lingers', 'mode=remux&t=25'), 'lingering')
  assert.ok(refusals > 0, 'it did refuse')
  // From then on it is given the time it needs, and the log says what happened (but not where)
  refusals = 0
  goesOnFrom(12, await stream('Lingers', 'mode=remux&t=12'), 'lingering still')
  assert.equal(refusals, 0, 'it was asked too soon again')
  const said = await until('the log says so', () =>
    readFileSync(join(dir, 'data/logs/server.log'), 'utf8').split('\n').find((l) => l.includes('refused a film')))
  assert.match(said, /One stream refused a film 1 time \(it answered 458\), until [\d.]+ s after/)
})

test('one that sends a film in portions notices a hang-up with the next, and is not asked before', { skip }, async () => {
  const film = files['portions.mp4']
  await browser('Portions', 'bytes=0-', 2_500_000)
  for (const [at, bytes] of [[20_000_000, 2_000_000], [10_000_000, 2000], [25_000_000, 2000]]) {
    const came = (await browser('Portions', `bytes=${at}-`, bytes)).data
    assert.equal(Buffer.compare(came, film.subarray(at, at + bytes)), 0)
  }
  // (and ffmpeg starts with a reader of its own, which hasn't seen yet how the film is sent)
  await closed('b')
  const left = new AbortController()
  for (const t of [12, 30]) {
    const r = await fetch(address('Portions', `stream?mode=remux&t=${t}&lane=1`), { headers: { cookie }, signal: left.signal })
    assert.ok((await r.body.getReader().read()).value.length > 0)
  }
  left.abort()
  assert.equal(refusals, 0, 'it was asked too soon')
})

test('one that stays full is left alone, also by the other ways of playing the film', { skip }, async () => {
  await browser('Skips', 'bytes=0-', 5_000_000)
  lingers = 60_000
  await browser('Skips', 'bytes=6000000-', 1_000_000)
  const no = await fetch(address('Skips', 'file'), { headers: { cookie, range: 'bytes=25000000-' } })
  assert.equal(no.status, 503)
  assert.match(await no.text(), /all its streams are in use/)
  assert.ok(refusals > 2 && refusals < 10, `asked ${refusals} times`)
  refusals = 0
  const began = performance.now()
  const other = await fetch(address('Skips', 'stream?mode=remux&t=30'), { headers: { cookie } })
  const came = await other.arrayBuffer().catch(() => new ArrayBuffer(0))
  open.clear()
  // (the head of a film at most, made from what is remembered of it)
  assert.ok(!other.ok || came.byteLength < 5000, 'nothing to play')
  assert.ok(performance.now() - began < 3000, 'and that is said at once')
  assert.equal(refusals, 0, 'the provider was not asked again')
})

test('refused in the middle of a film: what is remembered of its beginning and end is not passed off as it', { skip }, async (t) => {
  // (should this fail, the next ones needn't: they wait for nothing to be open)
  t.after(() => open.clear())
  // (the head, the index and the last seconds of both are remembered from here on. No other test plays these: with
  // the last 15 s remembered from one, all that is asked for below was there, and rightly played to its end.)
  for (const name of ['Barred', 'Shut']) {
    await press(name)
    for (const from of [LENGTH - 2, 3]) await stream(name, `mode=remux&t=${from}`)
  }
  await until('nothing is open', () => !open.size)
  lingers = 60_000
  await browser('Skips', 'bytes=0-', 5_000_000)
  await browser('Skips', 'bytes=25000000-', 2000)
  for (const name of ['Barred', 'Shut']) {
    const r = await fetch(address(name, 'stream?mode=remux&t=25&lane=3'), { headers: { cookie } })
    // Broken off, or an answer that says why: a browser given some of it, properly ended, takes the film for over
    const came = r.ok ? await r.arrayBuffer().catch(() => undefined) : undefined
    assert.ok(!came?.byteLength, `${name}: ${came?.byteLength} bytes, as if that were all of it`)
    if (!r.ok) assert.deepEqual([r.status, /all its streams are in use/.test((await r.json()).error)], [503, true])
    const film = films.find((f) => f.name.startsWith(name))
    const told = await api('POST', '/api/play/problem', { what: 'lost the connection', kind: 'movie', id: film.id })
    assert.ok(told.full, 'the player is told that there is no use in asking on')
    assert.match(told.why, /all its streams are in use/)
  }
})

test('lost in the middle of a film, and then refused: what came until then can be watched', { skip }, async () => {
  // (the player knows how long the film is, so it isn't taken for all of it)
  await press('Middle')
  await until('nothing is open', () => !open.size)
  breaks = 1
  lingers = 60_000
  const came = await stream('Middle', 'mode=remux&t=0').finally(() => open.clear())
  // (a third of what wasn't remembered from looking into it: between a third and a half of the film)
  for (const s of [came.video, came.audio]) assert.ok(s > LENGTH / 4 && s < LENGTH * 0.75, `${s} s of it`)
})

test('so is one that drops a connection too many without a word', { skip }, async () => {
  lingers = 900
  refuses = 'drops'
  goesOnFrom(25, await stream('Drops', 'mode=remux&t=25'), 'dropped')
  assert.ok(refusals > 0, 'it did drop one')
})

test('and one whose refusal looks like something else', { skip }, async () => {
  lingers = 900
  // (each with a film of its own, or what it asks for would be remembered)
  for (refuses of ODD_ONES) {
    const name = 'No ' + refuses, film = files[refuses + '.mp4']
    refusals = 0
    await forget()
    for (const at of [2_000_000, 25_000_000]) {
      const came = (await browser(name, `bytes=${at}-`, 1000)).data
      assert.equal(Buffer.compare(came, film.subarray(at, at + 1000)), 0, refuses)
    }
    assert.ok(refusals > 0, `${refuses}: it did refuse`)
    goesOnFrom(12, await stream(name, 'mode=remux&t=12'), refuses)
  }
})

test('a film with chapters starts as soon as any other', { skip }, async () => {
  // (there is more of this film to come, but it doesn't: whoever waits for its end waits for ever)
  for (const how of ['mode=remux&t=0', 'mode=remux&t=5', 'mode=transcode&q=480p&t=0']) {
    const left = new AbortController()
    const giveUp = setTimeout(() => left.abort(), 10_000)
    const r = await fetch(address('Chapters', `stream?${how}`), { headers: { cookie }, signal: left.signal })
      .catch(() => undefined)
    const first = await r?.body.getReader().read().catch(() => undefined)
    clearTimeout(giveUp)
    left.abort()
    assert.ok(first?.value?.length, how)
  }
})

test('a film the provider lists but has not got: that is what it says, and soon', { skip }, async () => {
  const began = Date.now()
  await assert.rejects(press('Gone'), (e) => e.status === 404 && /lists this, but doesn't have the file/.test(e.message))
  assert.ok(Date.now() - began < 5000, `after ${Date.now() - began} ms`)
  assert.ok(served > 1, 'asked more than once before that was believed')
  const asked = fetch(address('Gone', 'file'), { headers: { cookie } })
  // (it has the provider's stream by now, so a recording that needs one has to know of it)
  await until('it counts as watched before anything comes', async () =>
    (await api('GET', '/api/now')).sessions.some((s) => /^Gone/.test(s.title) && s.open === 1))
  assert.equal((await asked).status, 404)
})

/** What a browser gets of a film: `range` as it asks for it, all of it or the first `bytes` */
async function browser (name, range, bytes = Infinity) {
  const left = new AbortController()
  const r = await fetch(address(name, 'file?lane=b'), { headers: { cookie, ...(range && { range }) }, signal: left.signal })
  const parts = []
  let n = 0
  for await (const d of r.body) { parts.push(d); n += d.length; if (n >= bytes) break }
  left.abort()
  return { status: r.status, headers: r.headers, data: Buffer.concat(parts).subarray(0, bytes) }
}

test('a browser starting a film with its index at the end asks the provider for one place only', { skip }, async () => {
  await press('Index')
  const film = files['index.mp4']
  const index = film.lastIndexOf('moov') - 4
  await until('it is let go', () => !open.size)
  served = 0
  // The beginning, the index, and the beginning again, to go on from there
  assert.equal(Buffer.compare((await browser('Index', 'bytes=0-', 40)).data, film.subarray(0, 40)), 0)
  const end = await browser('Index', `bytes=${index}-`)
  assert.equal(end.headers.get('content-range'), `bytes ${index}-${film.length - 1}/${film.length}`)
  assert.equal(Buffer.compare(end.data, film.subarray(index)), 0)
  // (Chrome and Firefox ask for it from the last step of 32 KB before it)
  const step = index - index % 32768
  assert.notEqual(step, index)
  assert.equal(Buffer.compare((await browser('Index', `bytes=${step}-`)).data, film.subarray(step)), 0)
  assert.equal(served, 0, 'all that was known already')
  assert.equal(Buffer.compare((await browser('Index', 'bytes=0-')).data, film), 0)
  assert.equal(served, 1)
})

test('a film sent as it is: any part of it, and what breaks off is fetched again', { skip }, async () => {
  const film = files['parts.mp4']
  await press('Parts')
  const all = await browser('Parts')
  assert.deepEqual([all.status, Number(all.headers.get('content-length'))], [200, film.length])
  assert.equal(Buffer.compare(all.data, film), 0)
  for (const [from, to] of [[0, 1], [10, 2_000_000], [20_000_000, 20_000_500]]) {
    const r = await browser('Parts', `bytes=${from}-${to}`)
    assert.deepEqual([r.status, r.headers.get('content-range')], [206, `bytes ${from}-${to}/${film.length}`])
    assert.equal(Buffer.compare(r.data, film.subarray(from, to + 1)), 0, `${from} to ${to}`)
  }
  const head = await fetch(address('Parts', 'file'), { method: 'HEAD', headers: { cookie } })
  assert.equal(Number(head.headers.get('content-length')), film.length)
  breaks = 3
  assert.equal(Buffer.compare((await browser('Breaks', 'bytes=1000-')).data, film.subarray(1000)), 0, 'broken off')
  assert.equal(breaks, 0)
  assert.equal(most, 1, 'never two connections at once')
})

test('a skip in a browser is there as soon as the provider allows it', { skip }, async () => {
  lingers = 300
  await browser('Skips', 'bytes=0-', 15_000_000)
  const began = performance.now()
  await browser('Skips', 'bytes=16000000-', 1000)
  const took = performance.now() - began
  assert.ok(took < 1100, `${Math.round(took)} ms`)
})

test('a film with its sound behind its picture: read in both places, over a few connections', { skip }, async () => {
  for (const t of [0, 12]) {
    served = 0
    goesOnFrom(t, await stream('Apart', `mode=remux&t=${t}`), 'apart')
    // Its beginning, its index, its sound and its picture; then only the picture. One more where little of the
    // beginning had come when the index was wanted, as on a slow computer: the picture is gone back to twice then.
    const asked = places.slice(-served)
    assert.ok(served <= (t ? 1 : 5), `${served} connections from ${t} s on: ${asked.join(', ')}`)
    // And each time further on: what came of the picture is not asked for again
    const picture = asked.map((a) => Number(/bytes=(\d+)-/.exec(a)[1])).filter((at) => at < apart.sound - 32 * 1024)
    assert.deepEqual(picture, [...new Set(picture)].sort((a, b) => a - b), asked.join(', '))
  }
  assert.deepEqual([most, refusals], [1, 0])
})

test('and a browser may read it in both places at once', { skip }, async () => {
  const { film, sound } = apart
  const left = new AbortController()
  const from = async (at) => {
    const r = await fetch(address('Both', 'file?lane=two'), {
      headers: { cookie, range: `bytes=${at}-` }, signal: left.signal,
    })
    assert.equal(r.headers.get('content-range'), `bytes ${at}-${film.length - 1}/${film.length}`)
    const body = r.body.getReader()
    let have = 0
    /** Reads on until it has so much of it, and looks whether it is the film */
    return async (bytes) => {
      while (have < bytes) {
        const { value, done } = await body.read()
        assert.ok(!done, `it ended after ${have} bytes`)
        assert.equal(Buffer.compare(value, film.subarray(at + have, at + have + value.length)), 0, `from ${at + have} on`)
        have += value.length
      }
    }
  }
  // As Chrome does: a bit of the picture, the sound that goes with it, the next bit of the picture …
  const picture = await from(40)
  const voice = await from(sound)
  for (let n = 1; n <= 20; n++) { await picture(n * 1_000_000); await voice(n * 15_000) }
  left.abort()
  assert.ok(served <= 4, `${served} connections`)
  assert.deepEqual([most, refusals], [1, 0])
  // It may be back for more, so the stream is kept, but not from anybody else who needs it
  await sleep(2000)
  assert.deepEqual([served <= 4, await inUse()], [true, 1])
  goesOnFrom(30, await stream('Front', 'mode=remux&t=30'), 'somebody else')
  // And closed, it is let go of at once
  await browser('Both', 'bytes=0-', 1000)
  await closed('b')
  await until('it is let go', async () => !open.size && !await inUse(), 500)
})

test('a connection that is lost in the middle is taken up again there', { skip }, async () => {
  breaks = 1
  goesOnFrom(0, await stream('Broken', 'mode=remux&t=0'), 'broken off')
  assert.ok(served > 1, 'asked again for the rest')
})

test('a provider only ffmpeg can make sense of still plays', { skip }, async () => {
  goesOnFrom(0, await stream('Odd', 'mode=remux&t=0'), 'odd')
})

test('a film that turns out to be a playlist is fetched from where its pieces are', { skip }, async () => {
  goesOnFrom(0, await stream('Playlist', 'mode=remux&t=0'), 'a playlist')
})

test('Activity says where a film comes from, without the login', { skip }, async () => {
  await stream('End', 'mode=remux&t=25')
  const job = (await api('GET', '/api/now')).ffmpegRecent.find((j) => j.label.startsWith('End'))
  assert.equal(job.input, `http://127.0.0.1:${PROVIDER}/…/end.mp4 (from 25 s)`)
  assert.doesNotMatch(job.command, /\/u\/p\//)
})

test('a skip asks the provider for one place only', { skip }, async () => {
  for (const name of ['Front', 'End', 'Matroska']) {
    await press(name)
    await stream(name, 'mode=remux&t=25')
    await until('it is let go', () => !open.size)
    served = 0
    goesOnFrom(12, await stream(name, 'mode=remux&t=12'), name)
    assert.equal(served, 1, name)
  }
})

test('skipping on before the last skip got its turn: that one leaves the queue', { skip }, async () => {
  lingers = 700
  // (places that weren't read along with one before them, so back from the first: in MB, and in seconds. A film is
  // read 16 MB ahead, and more where the system takes megabytes off our hands, as Linux does. The first time it is
  // asked too soon, and a provider that says it is full is asked again 1.5 s later; by the second time that is known)
  for (const [what, most, places] of [['file', 2100, [20, 5, 8, 11, 14]], ['stream', 1900, [20, 5, 8, 10, 12]]]) {
    /** Asks for the film and reads a little of it. How long that took; given up after `patience`. */
    const ask = async (patience) => {
      const began = performance.now(), ctl = new AbortController()
      if (patience) setTimeout(() => ctl.abort(), patience)
      const place = places.shift()
      const r = await fetch(address('Queue', what === 'file' ? 'file?lane=2' : `stream?mode=remux&t=${place}&lane=2`), {
        headers: { cookie, range: `bytes=${place}000000-` },
        signal: ctl.signal,
      }).catch(() => null)
      const first = await r?.body.getReader().read().catch(() => null)
      ctl.abort()
      return first?.value?.length ? performance.now() - began : undefined
    }
    assert.ok(await ask(), 'it plays')
    const before = served + refusals
    for (const ms of [100, 250, 100]) assert.equal(await ask(ms), undefined, 'this one is given up while it waits')
    assert.equal(served + refusals, before, 'and the provider never heard of it')
    // As long as the provider counts the stream that was closed, and no longer for one that never began
    const took = await ask()
    assert.ok(took < most, `${what}: ${Math.round(took)} ms`)
  }
})

test('what is remembered and what comes from the provider fit together', { skip }, async () => {
  for (const [name, file] of [['Front', 'front.mp4'], ['End', 'end.mp4'], ['Matroska', 'film.mkv']]) {
    await stream(name, 'mode=remux&t=0')
    assert.equal(picture(join(dir, 'came.mp4')), picture(join(dir, file)), name)
  }
})

test('a film that is another file by now is read anew', { skip }, async () => {
  const before = files['end.mp4']
  await stream('End', 'mode=remux&t=25')
  files['end.mp4'] = files['shorter.mp4']
  // What was remembered of the old one is no use: this comes to little, or to nothing and an answer that
  // says so, and the player asks again
  const lost = await fetch(address('End', 'stream?mode=remux&t=12'), { headers: { cookie } })
  await lost.arrayBuffer()
  assert.ok([200, 502].includes(lost.status), `answered ${lost.status}`)
  const came = await stream('End', 'mode=remux&t=12')
  files['end.mp4'] = before
  assert.ok(Math.abs(came.video - 18) < 2.5, `${came.video} s of the new film`)
})

test('the beginnings of films are kept, not the films, and not without end', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'bcr-pieces-')), 'pieces.mjs')
  buildSync({
    entryPoints: [path('../src/stream/filmPieces.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out,
  })
  const { noteFilm, keepPiece, pieceFrom, knownFilm, forgetFilm } = await import(pathToFileURL(out))
  const MB = 1024 * 1024
  const size = 900 * MB
  const keep = (film, at, length) => {
    noteFilm(film, { size, type: 'video/mp4' })
    keepPiece(film, size, at, [Buffer.alloc(length, at % 251)])
  }
  keep('a', 0, 100)
  keep('a', 50, 100)
  assert.equal(pieceFrom('a', 60).length, 90, 'the piece that goes furthest')
  assert.equal(pieceFrom('a', 150), undefined)
  assert.equal(pieceFrom('a', NaN), undefined)
  assert.equal(knownFilm('b'), undefined)
  keep('a', 1000, 13 * MB)
  assert.equal(pieceFrom('a', 1000), undefined, 'too long: that is the film itself')
  keepPiece('a', 5, 3000, [Buffer.alloc(10)])
  assert.equal(pieceFrom('a', 3000), undefined, 'of another file')
  // More than there is room for: what wasn't used for longest goes
  for (let i = 1; i <= 5; i++) {
    keep('film ' + i, 0, 11 * MB)
    pieceFrom('a', 0)
  }
  assert.equal(knownFilm('film 1'), undefined)
  for (const film of ['a', 'film 2', 'film 5']) assert.ok(knownFilm(film), film)
  forgetFilm('a')
  assert.equal(pieceFrom('a', 0), undefined)
  rmSync(join(out, '..'), { recursive: true, force: true })
})

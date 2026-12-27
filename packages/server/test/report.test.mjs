// What is logged of how playing went (src/data/playLog.ts), and the report to hand on (src/data/report.ts), which must
// not have in it who is here, who the provider is or what was watched (src/data/mask.ts).
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SERVER = 7785
const base = `http://127.0.0.1:${SERVER}`
const AGENT = 'Mozilla/5.0 (Linux; Android 9; AFTSS) AppleWebKit/537.36 Chrome/108.0.5359.220 BroadcastrApp/0.1.1'
let server, dir, cookie = ''
const start = async () => {
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dir],
    { stdio: 'ignore' }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) return
    await new Promise((r) => setTimeout(r, 250))
  }
}
const call = async (method, path, body) => {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', 'user-agent': AGENT, cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  const jar = new Map(cookie.split('; ').filter(Boolean).map((c) => c.split('=')))
  for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v) }
  cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const text = await r.text()
  try { return JSON.parse(text) } catch { return text }
}
const log = () => readFileSync(join(dir, 'logs', 'server.log'), 'utf8')

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-report-'))
  await start()
  await call('POST', '/api/setup', { name: 'Marguerite' })
  await call('GET', '/api/me')
})
after(() => cleanUp(server, dir))

const { mask } = await import('data:text/javascript,' + encodeURIComponent((await esbuild.build({
  entryPoints: [join(root, 'packages/server/src/data/mask.ts')], bundle: true, format: 'esm', write: false,
})).outputFiles[0].text))
const names = {
  exact: [['Kim', '<profile 1>'], ['Best IPTV', '<provider 1>'], ['tv.best.example', '<address>']],
  titles: new Set(['CA| NEWS FHD', 'The Long Night (2024)', 'Up', 'Error', 'Heat', '24']),
}

test('a line keeps what it says and loses whom it is about', () => {
  const m = (line) => mask(line, names)
  assert.equal(
    m('2026-12-23T18:06:37.000Z [info] tuner opened: CA| NEWS FHD (HTTP MPEG-TS)'),
    '2026-12-23T18:06:37.000Z [info] tuner opened: <title> (HTTP MPEG-TS)'
  )
  assert.equal(m('[info] Best IPTV refused a film 3 times'), '[info] <provider 1> refused a film 3 times')
  assert.equal(m('player (Kim, Chrome/143.0.7499.24): The Long Night (2024) stood still'),
    'player (<profile 1>, Chrome/143.0.7499.24): <title> stood still')
  assert.equal(m('Kimberley waits'), 'Kimberley waits')
  assert.equal(m('asked http://u:p@tv.best.example/live/u/p/1.ts and got 458'), 'asked <address> and got 458')
  assert.equal(m('getaddrinfo ENOTFOUND other.example'), 'getaddrinfo ENOTFOUND <address>')
  assert.equal(m('GET /api/x?st=abc123&t=4'), 'GET /api/x?st=<…>&t=<…>')
  assert.equal(m('on 192.168.1.20 and fe80::1:2:3:4%en0'), 'on <ip> and <ip>')
  assert.equal(m('at /Users/kim/app/index.mjs:12:3'), 'at /Users/<user>/app/index.mjs:12:3')
  assert.equal(m('[warn] probe My Holiday.2019.mkv: broken'), '[warn] probe <file>.mkv: broken')
  assert.equal(m('[warn] library Kids: old summer films.AVI: broken'), '[warn] library <file>.avi: broken')
  // (a channel for one game, gone from the playlist since)
  const gone = 'EVENT (Arena 3) | Curling: Reds vs. Blues (Away) (2030-01-02 10:00)'
  for (const [before, after] of [
    ['[info] tuner opened: ', ' (HTTP MPEG-TS)'], ['[info] tuner closed: ', ''], ['[info] tuner closed: ', ' — It is gone'],
    ['[info] tuner closed: ', ' after 20 s (nothing came)'], ['[warn] played on TV: ', ': no picture after 15 s [live]'],
    ['[warn] player (Al, Mozilla/5.0 (X11) Chrome/1.0): ', ' stood still: at 3'], ['channel ', ': live, for 3 s'],
    ['[info] recording done: ', ' (20 MB)'], ['[warn] ffmpeg (', ' (remux)) exited 1: no'],
    ['[info] <p> had no stream for ', '. In use by: nobody here any more'],
    ['[info] ', ': 3 new episodes'], ['[info] ', ' is on at another time: what was booked goes with it'],
    ['[info] ', ': only a part was recorded (It began late.) It is fetched from catch-up.'],
    ['[warn] ', ': provider refused the connection, retrying (1)'],
    ['[warn] ', ': making the HDR picture SDR failed, converting it as it is'],
  ]) assert.equal(m(before + gone + after), before + '<title>' + after)
  assert.equal(m('player (Al, X (Y) Z): the app hit an error: x'), 'player (Al, X (Y) Z): the app hit an error: x')
  assert.equal(m('[error] Error: Heat failed after 24 s'), '[error] Error: <title> failed after 24 s')
  // (what an IPTV app asks at has its username and password in it: in logs from before those were left out)
  assert.equal(
    m('2026-12-23T18:06:37.000Z [error] request failed: GET /movie/kim/s3cret99/12.mkv: Error: no'),
    '2026-12-23T18:06:37.000Z [error] request failed: GET /movie/<user>/<password>/12.mkv: Error: no'
  )
  assert.equal(
    m('request failed: GET /timeshift/kim/s3cret99/60/2026-12-23:18-00/7.ts: Error: no'),
    'request failed: GET /timeshift/<user>/<password>/60/2026-12-23:18-00/7.ts: Error: no'
  )
})

test('a request that failed is logged without the username and password an IPTV app asks with', async () => {
  const { sendError, setHttpErrorLog } = await import('data:text/javascript,' + encodeURIComponent((await esbuild.build({
    entryPoints: [join(root, 'packages/server/src/http/router.ts')], bundle: true, format: 'esm', platform: 'node', write: false,
  })).outputFiles[0].text))
  const logged = []
  setHttpErrorLog((line) => logged.push(line))
  const failed = (path, status) => sendError(
    { req: { method: 'GET' }, res: { headersSent: false, writeHead () {}, end () {} }, url: new URL(path, 'http://tv') },
    // (each a fault of its own: the same one again is only counted)
    Object.assign(new Error('no'), { status, name: path })
  )
  for (const kind of ['live', 'movie', 'series', 'timeshift']) failed(`/${kind}/kim/s3cret99/60/12.mkv`, 500)
  failed('/api/vod/movie/12/file', 502)
  failed('/movie/kim/s3cret99/13.mkv', 404)
  assert.deepEqual(logged.map((l) => l.split(': ')[0]), [
    'GET /live/<user>/<password>/60/12.mkv', 'GET /movie/<user>/<password>/60/12.mkv',
    'GET /series/<user>/<password>/60/12.mkv', 'GET /timeshift/<user>/<password>/60/12.mkv', 'GET /api/vod/movie/12/file',
  ], 'only a fault of the server\'s is logged, with where it was')
})

const note = (more) => ({
  play: 'abc-1', kind: 'live', id: 'x', how: 'tuner', since: 0, played: 0, stops: 0, stopped: 0, longest: 0, full: 0, ...more,
})

test('how playing went is in the log, and counted for each device', async () => {
  await call('POST', '/api/devices/me', { screen: '1920 × 1080', model: 'AFTSS', cores: 4, light: true })
  assert.match(log(), /app opened: AFTSS Android TV app 0\.1\.1.*Chrome\/108\.0\.5359\.220, 1920 × 1080, 4 cores, with simple/)
  await call('POST', '/api/play/diary', note({ what: 'started', start: 2300, since: 2300 }))
  await call('POST', '/api/play/diary', note({ what: 'ended', start: 2300, since: 60_000, played: 50_000, stops: 2, stopped: 7000, longest: 4000 }))
  await call('POST', '/api/play/diary', note({ play: 'abc-2', what: 'stuck', since: 15_000, full: 12_000 }))
  await call('POST', '/api/play/diary', note({ play: 'abc-2', what: 'ended', since: 21_000, full: 18_000 }))
  await call('POST', '/api/play/diary', note({ play: 'abc-3', what: 'ended', since: 900 }))
  const said = log()
  assert.match(said, /\[info\] played on AFTSS: something: picture after 2\.3 s \[live, tuner\]/)
  assert.match(said, /ended after 50 s of picture, stopped 2 times for 7\.0 s \(the longest 4\.0 s\)/)
  assert.match(said, /\[warn\] played on AFTSS: something: left without a picture after 21 s .*18 s of it the provider said/)
  const [p, ...more] = await call('GET', '/api/admin/playback')
  assert.equal(more.length, 0)
  assert.deepEqual([p.device, p.plays, p.nothing, p.usual, p.stops], ['AFTSS', 2, 1, 2300, 2], 'one only passed isn\'t counted')
})

test('nonsense is refused', async () => {
  for (const bad of [{}, note({ what: 'exploded' }), note({ what: 'ended', play: '../x' })]) {
    assert.ok((await call('POST', '/api/play/diary', bad)).error)
  }
})

test('the report says how things are, and nothing of whose they are', async () => {
  await call('POST', '/api/sources', {
    name: 'Fernweh Streams', type: 'xtream', enabled: true, server: 'http://tv.fernweh.invalid:8080', username: 'marg77', password: 'hunter22', refresh: true,
  })
  await call('POST', '/api/play/problem', { what: 'hit an error', detail: 'at http://tv.fernweh.invalid/x for marg77', kind: 'page' })
  await new Promise((r) => setTimeout(r, 1500))
  const text = await call('GET', '/api/admin/report')
  for (const secret of ['Fernweh', 'fernweh', 'marg77', 'hunter22', 'Marguerite', hostname()]) {
    assert.ok(!text.includes(secret), `${secret} is in the report`)
  }
  assert.match(text, /1: xtream/)
  assert.match(text, /AFTSS Android TV app.*\| live \| 2 \| 1 \| 2\.3 s/)
  assert.match(text, /hit an error/)
  assert.match(text, /hwaccel none/)
  assert.ok(!/tmdbKey/.test(text))
})

test('only an admin gets it', async () => {
  const r = await fetch(base + '/api/admin/report')
  assert.equal(r.status, 401)
})

test('a server that crashed says so when it starts again', async () => {
  const end = (signal) => new Promise((r) => { server.once('exit', r); server.kill(signal) })
  await end('SIGTERM')
  assert.match(log(), /broadcastr stopped\n$/)
  await start()
  assert.ok(!/was not stopped the last time/.test(log()))
  await end('SIGKILL')
  await start()
  assert.match(log(), /was not stopped the last time/)
})

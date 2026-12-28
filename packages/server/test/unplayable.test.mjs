// What can't be played says why, at once, and in words that fit: a file of your own that is gone, may not be read
// or is damaged, and a media server (Plex, Jellyfin) that has lost a film, is switched off, says nothing, or no
// longer accepts the sign-in. A media server that was off kept the player trying for 50 seconds, and then the
// message was about converting.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7781, PLEX = 9977, JELLYFIN = 9979
const base = `http://127.0.0.1:${SERVER}`
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CAPS = { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false }

let dir, server, servers, cookie = '', plex, jellyfin
const here = (name) => join(dir, 'here', name, name + '.mp4')
const far = (name) => join(dir, 'far', 'Movies', name, name + '.mp4')

async function api (method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  const json = text ? JSON.parse(text) : null
  if (!r.ok) throw Object.assign(new Error(json?.error ?? text), { status: r.status, code: json?.code })
  return json
}
async function until (what, fn, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v
    assert.ok(Date.now() < end, 'timed out: ' + what)
    await sleep(200)
  }
}
function film (file, more = []) {
  mkdirSync(dirname(file), { recursive: true })
  const r = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=r=48000',
    '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...more, file,
  ], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}
const startServers = (token = 'secret-token') => {
  servers = spawn(process.execPath, [
    join(root, 'scripts/fake-media-server.mjs'), '--dir', join(dir, 'far'),
    '--plex', String(PLEX), '--jellyfin', String(JELLYFIN), '--token', token,
  ], { stdio: 'ignore' })
  return until('the media servers', () => fetch(`http://127.0.0.1:${JELLYFIN}/System/Info/Public`).then((r) => r.ok))
}
const stopServers = async () => {
  const gone = new Promise((r) => servers.once('exit', r))
  servers.kill()
  await gone
}
/** A film by its name, as it is on one source */
async function found (name, source) {
  // (a list has a film's copies by their ids alone: the copies themselves are asked for, as its page does)
  const listed = await api('GET', '/api/vod?kind=movie&group=all')
  const all = (await Promise.all(listed.map((m) =>
    m.versions?.length ? api('GET', `/api/versions?kind=movie&id=${encodeURIComponent(m.id)}`) : [m]))).flat()
  return all.find((m) => m.name === name && (source ? m.sourceId === source : m.sourceId.startsWith('lib:')))
}
const press = (id, more) => api('POST', '/api/play', { kind: 'movie', id, caps: CAPS, lane: 'test', ...more })
/** How soon pressing play is refused (ms), and in which words */
async function refused (id, more) {
  const began = Date.now()
  const e = await press(id, more).then(() => assert.fail('it gave a way to play it'), (x) => x)
  return { ms: Date.now() - began, status: e.status, said: e.message }
}
const why = (id) => api('POST', '/api/play/problem', { what: 'could not play it', kind: 'movie', id })

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-unplayable-'))
  for (const n of ['Here One (2001)', 'Here Two (2002)', 'Here Three (2003)']) film(here(n))
  // (larger than what is remembered of a film once it has been read: the rest has to come from the server)
  film(far('Far One (1991)'), [
    '-t', '20', '-b:v', '8M', '-minrate', '8M', '-maxrate', '8M', '-bufsize', '8M', '-x264-params', 'nal-hrd=cbr',
    '-movflags', '+faststart',
  ])
  for (const n of ['Far Two (1992)', 'Far Three (1993)', 'Far Four (1994)', 'Far Five (1995)']) film(far(n))
  await startServers()
  server = spawn(process.execPath, [
    join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1',
    '--data', join(dir, 'data'),
  ], { stdio: 'ignore' })
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('POST', '/api/libraries', { name: 'Films', kind: 'movies', paths: [join(dir, 'here')], enabled: true })
  plex = 'srv:' + (await api('POST', '/api/servers', {
    type: 'plex', url: `http://127.0.0.1:${PLEX}`, token: 'secret-token',
  })).id
  jellyfin = 'srv:' + (await api('POST', '/api/servers', {
    type: 'jellyfin', url: `127.0.0.1:${JELLYFIN}`, username: 'demo', password: 'pw',
  })).id
  await until('everything to be listed', async () =>
    await found('Here Three') && await found('Far Five', plex) && await found('Far Five', jellyfin))
})
after(async () => {
  servers?.kill()
  await cleanUp(server, dir)
})

test('a file of your own that is gone, or may not be read, is not tried at all', { skip }, async () => {
  const one = await found('Here One'), two = await found('Here Two')
  assert.equal((await press(one.id)).type, 'direct')
  rmSync(here('Here One (2001)'))
  // (or the folder was looked through again meanwhile, and the film is off the list)
  const gone = await refused(one.id)
  assert.match(gone.said, /isn't where it was|no longer in the library/)
  assert.equal(gone.status, 404)
  if (process.platform === 'win32' || process.getuid?.() === 0) return
  chmodSync(here('Here Two (2002)'), 0o000)
  assert.match((await refused(two.id)).said, /isn't allowed to read this file/)
  chmodSync(here('Here Two (2002)'), 0o644)
})

test('a file that is damaged: the answer says so, and no other way of playing it is tried', { skip }, async () => {
  const three = await found('Here Three')
  await press(three.id)
  writeFileSync(here('Here Three (2003)'), Buffer.alloc(400_000, 7))
  const plan = await press(three.id, { force: 'remux' })
  const came = await fetch(base + (plan.streamUrl ?? plan.url), { headers: { cookie } })
  // ("200 OK" and nothing, it used to be: the reason was only in the log)
  assert.equal(came.status, 502)
  assert.match((await came.json()).error, /damaged or incomplete/)
  const told = await why(three.id)
  assert.match(told.why, /damaged or incomplete/)
  assert.equal(told.final, true)
})

test('a media server that has lost a film says so by its name, and its library is read again', { skip }, async () => {
  const five = await found('Far Five', plex)
  rmSync(far('Far Five (1995)'))
  const { ms, status, said } = await refused(five.id)
  assert.match(said, /^Fake Plex doesn't have this file any more/)
  assert.equal(status, 404)
  assert.ok(ms < 3000, `${ms} ms`)
  await until('it to be off the list', async () => !await found('Far Five', plex))
})

test('one that is switched off: said in a moment, by its name, and nothing else is tried', { skip }, async () => {
  // One film has been looked into and partly read before, the other never
  const one = await found('Far One', plex), two = await found('Far Two', jellyfin)
  const plan = await press(one.id)
  const first = await fetch(base + plan.url, { headers: { cookie, range: 'bytes=0-99999' } })
  assert.equal((await first.arrayBuffer()).byteLength, 100_000)
  await api('POST', '/api/hls/stop', { lane: 'test' })
  await stopServers()
  const never = await refused(two.id)
  assert.match(never.said, /^Fake Jellyfin isn't answering\. Is it switched on/)
  assert.ok(never.ms < 3000, `${never.ms} ms`)
  // (what it is like is known, so there is a way of playing it: the film itself then doesn't come)
  const again = await press(one.id)
  const began = Date.now()
  const end = statSync(far('Far One (1991)')).size - 500_000
  const rest = await fetch(base + again.url, { headers: { cookie, range: `bytes=${end}-` } })
  assert.equal(rest.status, 502)
  assert.match((await rest.json()).error, /^Fake Plex isn't answering/)
  assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms`)
  const told = await why(one.id)
  assert.match(told.why, /^Fake Plex isn't answering/)
  assert.equal(told.final, true)
})

test('one that takes the call and says nothing is not waited for long', { skip }, async () => {
  const three = await found('Far Three', plex)
  const calls = new Set()
  const silent = createServer((c) => calls.add(c))
  await new Promise((r) => silent.listen(PLEX, '127.0.0.1', r))
  try {
    const { ms, said } = await refused(three.id)
    assert.match(said, /^Fake Plex isn't answering/)
    assert.ok(ms < 9000, `${ms} ms`)
  } finally {
    for (const c of calls) c.destroy()
    await new Promise((r) => silent.close(r))
  }
})

test('one that no longer accepts the sign-in says where to put that right', { skip }, async () => {
  const four = await found('Far Four', plex)
  await startServers('another-token')
  const { said } = await refused(four.id)
  assert.match(said, /^Fake Plex no longer accepts the sign-in broadcastr has for it\. Connect it again in Settings/)
})

test('a provider that is not there: said once, and no other way of playing it is tried', { skip }, async () => {
  const src = await api('POST', '/api/sources', { type: 'm3u', name: 'Gone', enabled: true })
  const list = ['mp4', 'mkv'].map((x) => `#EXTINF:-1 group-title="Movies",Gone ${x} (2020)\nhttp://127.0.0.1:18806/${x}.${x}\n`)
  const up = await fetch(`${base}/api/sources/${src.id}/upload`, {
    method: 'POST', headers: { 'content-type': 'text/plain', cookie }, body: '#EXTM3U\n' + list.join(''),
  })
  assert.equal(up.status, 200)
  for (const x of ['mp4', 'mkv']) {
    const film = await until('the film', () => found(`Gone ${x} (2020)`, src.id))
    const began = Date.now()
    // (as it is, and repackaged by ffmpeg)
    const plan = await press(film.id, x === 'mkv' ? { force: 'remux' } : {}).catch((e) => e)
    if (plan.url) {
      const r = await fetch(base + plan.url, { headers: { cookie } })
      await r.arrayBuffer().catch(() => undefined)
      assert.equal(r.status, 502)
    }
    const p = await why(film.id)
    assert.deepEqual([p.why, p.final], ["Your provider didn't answer.", true], x)
    assert.ok(Date.now() - began < 20_000, `${x} took ${Date.now() - began} ms`)
  }
})

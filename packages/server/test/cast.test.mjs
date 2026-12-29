// Playing on a Chromecast (src/cast, src/api/routes/cast.ts): its protocol, and a channel, films and what may not be,
// on a pretend one on this computer. Nothing here looks for a real one, or talks to it.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { cookiesOf, out, root, sleep, start } from './ownServer.mjs'
import { pretendCast, wire } from './pretendCast.mjs'

const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const TV = 'cast:pretend'
let s, tv, provider, dir, channels, movies

const wait = async (what, fits, tries = 600) => {
  for (let i = 0; i < tries; i++) { const x = await fits(); if (x) return x; await sleep(100) }
  assert.fail(`waited in vain for ${what}\n${s.log().split('\n').slice(-15).join('\n')}`)
}
const remotes = async (who = s.admin) => (await s.call('GET', '/api/remotes', null, who)).body
const state = async (who) => (await remotes(who)).find((d) => d.id === TV)?.state
const tell = (command, who = s.admin) => s.call('POST', `/api/remotes/${TV}`, command, who)
const player = (what, more = {}, who) => tell({ do: 'player', what, ...more }, who)
const playing = (title) => wait(`${title} to play`, async () => {
  const x = await state()
  if (x?.status === 'error') assert.fail(x.sub)
  return x?.status === 'playing' && x.title === title && x
})

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-casttest-'))
  const films = join(dir, 'films')
  mkdirSync(films)
  const make = (args, file) => {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=10:d=120', '-f', 'lavfi',
      '-i', 'sine=d=120', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '20', '-pix_fmt', 'yuv420p', ...args, join(films, file)])
    assert.equal(r.status, 0, String(r.stderr))
  }
  make(['-c:a', 'aac'], 'Plain Film (2001).mp4')
  make(['-c:a', 'ac3'], 'Packed Film (2002).mkv')
  writeFileSync(join(films, 'Packed Film (2002).en.srt'), '1\n00:00:50,000 --> 00:00:52,000\nHello there\n')
  provider = spawn(process.execPath, [join(root, 'scripts/fake-provider.mjs'), '--port', '9947', '--max', '1',
    '--dir', join(tmpdir(), 'broadcastr-fake-provider'), '--logos'], { stdio: 'ignore' })
  tv = await pretendCast(9948)
  s = await start(7795, { env: { BROADCASTR_PRETEND_CAST: '127.0.0.1:9948:Chromecast' } })
  // (the first time ever it makes its films, before it answers)
  await wait('the provider', () => fetch('http://127.0.0.1:9947/').then(() => true, () => false), 900)
  await s.call('POST', '/api/sources', {
    type: 'xtream', name: 'Prov', enabled: true, server: 'http://127.0.0.1:9947', username: 'demo', password: 'demo', refresh: true,
  }, s.admin)
  await s.call('POST', '/api/libraries', { name: 'Films', kind: 'movies', path: films, paths: [films], enabled: true }, s.admin)
  channels = await wait('channels', async () => {
    const r = (await s.call('GET', '/api/channels?group=all', null, s.admin)).body
    return Array.isArray(r) && r.length > 3 && r
  })
  movies = await wait('films', async () => {
    const r = (await s.call('GET', '/api/vod?kind=movie', null, s.admin)).body
    const own = Array.isArray(r) ? r.filter((m) => /Film/.test(m.name) && m.sourceId.startsWith('lib:')) : []
    return own.length === 2 && own
  })
})
after(async () => {
  tv?.close()
  await s?.stop()
  provider?.kill()
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('messages go there and back, in pieces too, and nonsense is no message', () => {
  const m = { from: 'a', to: 'b', namespace: 'urn:x', text: JSON.stringify({ long: 'é'.repeat(5000) }) }
  const both = Buffer.concat([wire.writeMessage(m), wire.writeMessage({ ...m, text: '{}' })])
  const reader = new wire.MessageReader()
  const got = []
  for (let i = 0; i < both.length; i += 700) got.push(...reader.read(both.subarray(i, i + 700)))
  assert.deepEqual(got, [m, { ...m, text: '{}' }])
  assert.throws(() => new wire.MessageReader().read(Buffer.from('GET / HTTP/1.1')))
  assert.throws(() => new wire.MessageReader().read(Buffer.from([0, 0, 0, 2, 0x12, 200])))
})

test('what devices on a network answer: those with a picture, and rubbish does no harm', async () => {
  const built = await esbuild.build({
    entryPoints: [join(root, 'packages/server/src/cast/mdns.ts')], bundle: true, format: 'esm', write: false, platform: 'node',
  })
  const { question, readAnswer } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
  assert.ok(question().includes('_googlecast'))
  const name = (...parts) => Buffer.concat([...parts.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0])])
  const service = name('_googlecast', '_tcp', 'local')
  const instance = name('Living.room', '_googlecast', '_tcp', 'local')
  const record = (n, type, data) => {
    const head = Buffer.alloc(10)
    head.writeUInt16BE(type, 0); head.writeUInt16BE(1, 2); head.writeUInt16BE(data.length, 8)
    return Buffer.concat([n, head, data])
  }
  const answer = (ca) => Buffer.concat([
    Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 3]),
    record(service, 12, instance),
    record(instance, 16, Buffer.concat(['id=abc', 'fn=Living <room>', 'md=Chromecast', `ca=${ca}`]
      .map((t) => Buffer.concat([Buffer.from([t.length]), Buffer.from(t)])))),
    record(instance, 33, Buffer.concat([Buffer.from([0, 0, 0, 0, 0x1f, 0x49]), name('tv', 'local')])),
    record(name('tv', 'local'), 1, Buffer.from([192, 0, 2, 7])),
  ])
  assert.deepEqual(readAnswer(answer(5), '192.0.2.1'), [
    { id: 'abc', name: 'Living room', model: 'Chromecast', host: '192.0.2.7', port: 8009 },
  ])
  assert.deepEqual(readAnswer(answer(4), '192.0.2.1'), [], 'a loudspeaker')
  const whole = answer(5)
  for (let i = 0; i < whole.length; i++) readAnswer(whole.subarray(0, i), '')
  readAnswer(Buffer.concat([whole.subarray(0, 12), Buffer.from([0xc0, 12])]), '')
})

test('a channel plays there, with nothing but its own address; the next one follows', { skip }, async () => {
  const ch = channels[0]
  assert.equal((await tell({ do: 'play', item: { kind: 'live', id: ch.id, group: 'all' } })).status, 200)
  const at = await playing(ch.name)
  assert.equal(at.live, true)
  const { media } = tv.loads.at(-1)
  assert.equal(media.streamType, 'LIVE')
  assert.doesNotMatch(JSON.stringify(media), /st=|demo|9947/, 'no sign-in, and nothing of the provider')
  for (const f of tv.fetched) { assert.equal(f.status, 200, f.url); assert.equal(f.cors, '*'); assert.ok(f.body.length) }
  assert.equal(tv.fetched.at(-1).body[0], 0x47, 'MPEG-TS')
  await player('channel', { by: 1 })
  await playing(channels[1].name)
  // (one connection to the provider: the first channel has to be gone for the second to play)
  assert.equal((await fetch(media.contentUrl)).status, 404, 'what is over is not to be had any more')
})

test('louder, muted, paused, and closed with the TV\'s own remote', { skip }, async () => {
  await player('volume', { by: 1 })
  await wait('the volume', () => Math.abs(tv.volume.level - 0.45) < 0.001)
  await player('mute', { to: 1 })
  await wait('no sound', async () => tv.volume.muted && (await state()).muted)
  await player('pause')
  await wait('a pause', async () => (await state()).status === 'paused')
  tv.say({ playerState: 'IDLE', idleReason: 'CANCELLED' })
  await wait('nothing', async () => !(await state()).item)
  await wait('its tuner to close', async () => {
    const { status, body } = await s.call('GET', '/api/now', null, s.admin)
    assert.equal(status, 200)
    return body.tuners.every((t) => !t.viewers)
  })
})

test('a plain film goes as it is, and a skip is a skip', { skip }, async () => {
  const film = movies.find((m) => /Plain/.test(m.name))
  await tell({ do: 'play', item: { kind: 'movie', id: film.id }, at: 20 })
  await playing('Plain Film')
  const load = tv.loads.at(-1)
  assert.equal(load.media.contentType, 'video/mp4')
  assert.equal(load.currentTime, 20)
  assert.equal(tv.fetched.at(-1).status, 206)
  const { length } = tv.loads
  await player('skip', { by: 10 }); await player('skip', { by: 10 }); await player('skip', { by: 10 })
  await wait('the skip', () => tv.heard.at(-1).type === 'SEEK')
  assert.ok(Math.abs(tv.heard.at(-1).currentTime - 50) < 3, 'three presses are one skip of 30 s')
  assert.equal(tv.loads.length, length)
  await playing('Plain Film')
})

test('one that has to be repackaged comes from the place asked for, with its subtitles there too', { skip }, async () => {
  assert.equal((await s.call('PATCH', '/api/me/prefs', { subtitles: 'on', subLang: 'en' }, s.admin)).status, 200)
  const film = movies.find((m) => /Packed/.test(m.name))
  tv.fetched.length = 0
  await tell({ do: 'play', item: { kind: 'movie', id: film.id }, at: 40 })
  const at = await playing('Packed Film')
  assert.ok(at.position >= 38 && at.position < 46, `at ${at.position}`)
  assert.equal(Math.round(at.to), 120)
  assert.ok(tv.fetched.every((f) => f.status === 200), JSON.stringify(tv.fetched.map((f) => [f.url, f.status])))
  const subs = tv.fetched.find((f) => f.url.endsWith('subs.vtt'))?.body.toString() ?? ''
  assert.match(subs, /Hello there/)
  assert.match(subs, /^00:(00:)?(09|1[0-2])\.\d+ -->/m, 'the line at 0:50, counted from where it began')
  await player('seek', { to: 90 })
  await wait('the seek', async () => { const x = await state(); return x.status === 'playing' && x.position >= 88 && x.position < 97 })
})

test('one it can\'t show is converted, once', { skip }, async () => {
  tv.refuse = (load) => tv.loads.length < before2 + 2
  const before2 = tv.loads.length
  const film = movies.find((m) => /Plain/.test(m.name))
  await tell({ do: 'play', item: { kind: 'movie', id: film.id }, at: 0 })
  await playing('Plain Film')
  tv.refuse = () => false
  assert.equal(tv.loads.length, before2 + 2)
  assert.match(tv.loads.at(-1).media.contentType, /mpegurl/)
  tv.refuse = () => true
  await tell({ do: 'play', item: { kind: 'movie', id: film.id }, at: 0 })
  const said = await wait('an error', async () => { const x = await state(); return x.status === 'error' && x })
  assert.match(said.sub, /can't play it/)
  tv.refuse = () => false
})

test('another profile sees that it is in use and no more, and nobody casts from outside', { skip }, async () => {
  const film = movies.find((m) => /Plain/.test(m.name))
  await tell({ do: 'play', item: { kind: 'movie', id: film.id }, at: 0 })
  await playing('Plain Film')
  const kim = (await s.call('POST', '/api/users', { name: 'Kim', password: 'kim-pass-1' }, s.admin)).body
  const as = { cookie: cookiesOf(await s.call('POST', '/api/login', { userId: kim.id, password: 'kim-pass-1' })) }
  const seen = (await remotes(as)).find((d) => d.id === TV)
  assert.equal(seen.busy, true)
  assert.equal(seen.state, null)
  assert.equal((await player('stop', {}, as)).status, 409)
  const away = await s.away()
  assert.equal((await remotes(away)).some((d) => d.id === TV), false)
  assert.equal((await player('stop', {}, away)).status, 403)
  const url = tv.loads.at(-1).media.contentUrl
  assert.equal((await fetch(url, { headers: { range: 'bytes=0-9' } })).status, 206)
  assert.equal((await fetch(url, { headers: out() })).status, 404, 'its address is no good outside')
  assert.equal((await fetch(url.replace(/cast\/[^/]+/, 'cast/guessed'))).status, 404)
})

test('what is locked asks for the PIN first', { skip }, async () => {
  const ch = channels[0]
  assert.equal((await s.call('POST', '/api/parental/pin', { pin: '4821' }, s.admin)).status, 200)
  const locked = await s.call('POST', '/api/parental/lock', { kind: 'channel', id: ch.id, locked: true }, s.admin)
  assert.equal(locked.status, 200, locked.text)
  await s.call('POST', '/api/parental/relock', null, s.admin)
  const { length } = tv.loads
  assert.equal((await tell({ do: 'play', item: { kind: 'live', id: ch.id } })).status, 423)
  assert.equal(tv.loads.length, length)
  assert.equal((await state()).title, 'Plain Film', 'what played goes on')
})

test('how far it got is kept, and stopping closes its player', { skip }, async () => {
  const film = movies.find((m) => /Plain/.test(m.name))
  await player('seek', { to: 60 })
  await sleep(6500)
  await player('stop')
  await wait('its player to close', () => !tv.running)
  assert.equal((await state()).item, undefined)
  const p = (await s.call('GET', `/api/progress?ids=${encodeURIComponent(film.id)}`, null, s.admin)).body[film.id]
  assert.ok(p.position >= 60 && p.position < 75, JSON.stringify(p))
})

test('switched off, there is none', { skip }, async () => {
  assert.equal((await s.call('PATCH', '/api/admin/settings', { cast: false }, s.admin)).status, 200)
  assert.equal((await remotes()).some((d) => d.id === TV), false)
  assert.equal((await player('stop')).status, 404)
})

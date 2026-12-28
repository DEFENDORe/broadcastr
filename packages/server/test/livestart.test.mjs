// How soon a channel starts when ffmpeg has a part in it: to convert Dolby sound, or to make a lower
// quality. The provider here sends a channel exactly as fast as it plays, so every second that ffmpeg
// spends looking at it first is a second somebody waits.
//   npm test   (npm run build first; needs ffmpeg with libx264)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7771, PROVIDER = 9963
const base = `http://127.0.0.1:${SERVER}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (bin, args) => spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 1 << 28 })
const skip = /\blibx264\b/.test(run('ffmpeg', ['-hide_banner', '-encoders']).stdout ?? '')
  ? false
  : 'needs ffmpeg with libx264'

/** Left to itself ffmpeg looks for five seconds; half a second is enough, and the rest is for slow computers */
const SOON = 3500
const TS = 188, SOUND = 0x101

let dir, server, provider, cookie = ''
let channels = {}
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function until (what, fn) {
  const end = Date.now() + 25_000
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(100)
  }
}

/** A channel as pieces, each with the moment (ms) it is due by the channel's own clock */
function pieces (ts) {
  const out = []
  let from = 0, first
  for (let i = 0; i < ts.length; i += TS) {
    const clock = (ts[i + 3] & 0x20) && ts[i + 4] && (ts[i + 5] & 0x10) ? ts.readUInt32BE(i + 6) / 45 : undefined
    if (clock === undefined) continue
    first ??= clock
    if (i > from) out.push({ due: clock - first, data: ts.subarray(from, i) })
    from = i
  }
  return out
}
/** The same channel with its sound only starting after a while. It is listed all along. */
function soundFrom (ms, list) {
  return list.map(({ due, data }) => {
    const keep = []
    for (let i = 0; i < data.length; i += TS) {
      const pid = ((data[i + 1] & 31) << 8) | data[i + 2]
      if (pid !== SOUND || due >= ms) keep.push(data.subarray(i, i + TS))
    }
    return { due, data: Buffer.concat(keep) }
  })
}

/** Watches a channel for four seconds: how long until something came, and what is in it */
async function watch (name, quality) {
  const began = Date.now()
  const plan = await api('POST', '/api/play', {
    kind: 'live', id: channels[name].id, quality, caps: {}, lane: name, turn: 1,
  })
  const ctrl = new AbortController()
  const got = []
  let first
  try {
    const r = await fetch(`${base}/api/tuners/${plan.tuner.id}/stream?v=${name}`, {
      headers: { cookie }, signal: ctrl.signal,
    })
    for await (const chunk of r.body) {
      if (first === undefined) {
        first = Date.now() - began
        setTimeout(() => ctrl.abort(), 4000)
      }
      got.push(chunk)
    }
  } catch (e) {
    if (e.name !== 'AbortError') throw e
  }
  await api('POST', `/api/admin/tuners/${plan.tuner.id}/stop`)
  const file = join(dir, name + '.ts')
  writeFileSync(file, Buffer.concat(got))
  const { streams } = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]).stdout)
  const of = (type) => streams.find((s) => s.codec_type === type)
  return { first, video: of('video'), audio: of('audio') }
}

async function startServer () {
  server = spawn(process.execPath, [
    fileURLToPath(new URL('../dist/server.mjs', import.meta.url)),
    '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data'),
  ], { stdio: 'ignore' })
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-start-'))
  const made = (name, sound) => {
    const file = join(dir, name + '.ts')
    const r = run('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25', '-f', 'lavfi', '-i', 'sine=r=48000', '-t', '20',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', sound, '-f', 'mpegts', file,
    ])
    assert.equal(r.status, 0, r.stderr)
    return pieces(readFileSync(file))
  }
  const plain = made('made-aac', 'aac')
  const dolby = made('made-ac3', 'ac3')
  const lists = {
    Plain: plain, Dolby: dolby, Late: soundFrom(2000, plain),
    Mute: soundFrom(Infinity, plain), MuteDolby: soundFrom(Infinity, dolby), Later: soundFrom(5500, dolby),
  }
  provider = createServer((req, res) => {
    if (req.url === '/list.m3u') {
      res.end('#EXTM3U\n' + Object.keys(lists).map((n) =>
        `#EXTINF:-1 group-title="News",${n}\nhttp://127.0.0.1:${PROVIDER}/live/${n}.ts\n`).join(''))
      return
    }
    const list = lists[/(\w+)\.ts$/.exec(req.url)?.[1]]
    res.writeHead(200, { 'content-type': 'video/mp2t' })
    const began = Date.now()
    let i = 0
    const t = setInterval(() => {
      while (i < list.length && list[i].due <= Date.now() - began) res.write(list[i++].data)
    }, 20)
    res.on('close', () => clearInterval(t))
  })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  await startServer()
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('POST', '/api/sources', {
    name: 'TV', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`, proxy: 'off', refresh: true,
  })
  const all = await until('the channels', async () => {
    const l = await api('GET', '/api/channels')
    return l.length === 6 && l
  })
  channels = Object.fromEntries(all.map((c) => [c.name, c]))
})
after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

test('a channel with Dolby sound starts soon, with its sound converted', { skip }, async () => {
  const { first, video, audio } = await watch('Dolby', 'original')
  assert.ok(first < SOON, `${first} ms`)
  assert.deepEqual([video?.codec_name, video?.height, audio?.codec_name], ['h264', 360, 'aac'])
})

test('a lower quality starts soon', { skip }, async () => {
  const { first, video, audio } = await watch('Plain', '480p')
  assert.ok(first < SOON, `${first} ms`)
  assert.deepEqual([video?.codec_name, audio?.codec_name], ['h264', 'aac'])
  assert.ok(Math.abs(video.start_time - audio.start_time) < 0.2, 'picture and sound begin together')
})

test('sound that only starts later is there all the same', { skip }, async () => {
  const { video, audio } = await watch('Late', '480p')
  assert.deepEqual([video?.codec_name, audio?.codec_name], ['h264', 'aac'])
  const later = audio.start_time - video.start_time
  assert.ok(later > 1.6 && later < 2.4, `two seconds after the picture, as it was sent (${later})`)
})

test('sound that is listed and never comes does not keep the picture back', { skip }, async () => {
  for (const [name, quality] of [['MuteDolby', 'original'], ['Mute', 'original'], ['MuteDolby', '480p']]) {
    const { first, video, audio } = await watch(name, quality)
    assert.equal(video?.codec_name, 'h264', `${name} ${quality}`)
    assert.ok(first < SOON + 4000, `${name} ${quality}: ${first} ms`)
    // (where nothing converts it, it had been handed on as it is by the time that was known)
    if (name === 'MuteDolby') assert.equal(audio, undefined, `${name} ${quality}: a player would wait for it`)
  }
})

test('… and is there once it comes', { skip }, async () => {
  const { tuner } = await api('POST', '/api/play', {
    kind: 'live', id: channels.Later.id, quality: 'original', caps: {}, lane: 'later', turn: 1,
  })
  // What a viewer gets ends where something else is inside, and the player asks for what comes after it
  let at = 0
  const read = async (ms) => {
    const got = []
    const r = await fetch(`${base}/api/tuners/${tuner.id}/stream?v=later&offset=${at}`, {
      headers: { cookie }, signal: AbortSignal.timeout(ms),
    })
    try { for await (const chunk of r.body) got.push(chunk) } catch (e) { assert.equal(e.name, 'TimeoutError') }
    at += Buffer.concat(got).length
    const file = join(dir, 'later.ts')
    writeFileSync(file, Buffer.concat(got))
    const { streams } = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]).stdout)
    return streams.map((s) => s.codec_name).sort()
  }
  assert.deepEqual(await read(15_000), ['h264'])
  assert.deepEqual(await read(4000), ['aac', 'h264'])
  await api('POST', `/api/admin/tuners/${tuner.id}/stop`)
})

test('the limit on conversions counts what is watched, not what was just left', { skip }, async () => {
  await api('PATCH', '/api/admin/settings', { maxTranscodes: 1 })
  let turn = 1
  const playing = {}
  const play = async (lane, name, quality) => {
    const plan = await api('POST', '/api/play', {
      kind: 'live', id: channels[name].id, quality, caps: {}, lane, turn: ++turn, replaces: playing[lane],
    })
    playing[lane] = { tuner: plan.tuner.id, viewer: plan.viewer }
    await until('it is being converted', async () => (await api('GET', '/api/now')).ffmpeg.length)
    return plan.tuner.profile
  }
  const tuners = async () => (await api('GET', '/api/now')).tuners.map((t) => t.profile).sort()
  for (const quality of ['720p', '480p', '360p', '720p']) assert.equal(await play('one', 'Plain', quality), quality)
  assert.deepEqual(await tuners(), ['720p', 'original'], 'one conversion, of what is watched')
  for (const name of ['Dolby', 'Late', 'Plain']) assert.equal(await play('one', name, '720p'), '720p')
  // Somebody else is watching it: that stays, and another one is refused
  await assert.rejects(play('two', 'Plain', '480p'), /503.*already transcoding 1 stream /)
  assert.deepEqual(await tuners(), ['720p', 'original'])
  await api('POST', `/api/admin/tuners/${playing.one.tuner}/stop`)
})

test('nothing of a channel stays on the disk when the server stops, nor after one that was killed', { skip }, async () => {
  const buffers = join(dir, 'data', 'buffers')
  await api('POST', '/api/play', { kind: 'live', id: channels.Plain.id, quality: 'original', caps: {}, lane: 'last', turn: 1 })
  await until('what it keeps of the channel', async () => readdirSync(buffers).length > 0)
  const gone = new Promise((r) => server.once('exit', r))
  server.kill()
  await gone
  assert.deepEqual(readdirSync(buffers), [], 'asked to stop')
  // (one that is killed has no time for that: the next one finds its files)
  writeFileSync(join(buffers, 'left.ts'), 'an hour of television')
  await startServer()
  assert.deepEqual(readdirSync(buffers), [])
})

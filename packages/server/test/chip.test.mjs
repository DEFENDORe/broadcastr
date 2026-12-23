// Decoding on the graphics chip: tried out before it is relied on, used for what it can read, and when
// it fails after all the video is converted another way. The chip is played by a stand-in for ffmpeg,
// so this runs on computers without one; where there is a real one (a Mac), that is tried as well.
// And what comes as fields (interlaced) is made whole pictures on the way, by the processor.
//   npm test   (npm run build first; needs ffmpeg with libx264 and libx265)

import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7769, PROVIDER = 9961
const base = `http://127.0.0.1:${SERVER}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const MAC = process.platform === 'darwin'
const CHIP = MAC ? 'videotoolbox' : 'nvenc'

const run = (bin, args, opts = {}) => spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts })
const encoders = run('ffmpeg', ['-hide_banner', '-encoders']).stdout ?? ''
const filters = run('ffmpeg', ['-hide_banner', '-filters']).stdout ?? ''
const skip = process.platform === 'win32' ? 'the stand-in is a script'
  : !/\blibx264\b/.test(encoders) || !/\blibx265\b/.test(encoders) ? 'needs ffmpeg with libx264 and libx265'
    : !/\szscale\s/.test(filters) || !/\stonemap\s/.test(filters) ? 'needs ffmpeg with zscale and tonemap'
      : false
/** A chip in this very computer? */
const real = !skip && MAC && run('ffmpeg', [
  '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '5', '-c:v', 'h264_videotoolbox', '-f', 'null', '-',
]).status === 0

/**
 * The stand-in: ffmpeg as it is, except that it has an encoder on a chip and decodes there. What is asked
 * of the chip is done by the processor, unless the film's name (or a file beside it) says it fails.
 */
const standIn = (real, dir) => `#!${process.execPath}
const { spawn, spawnSync } = require('node:child_process')
const { appendFileSync, existsSync } = require('node:fs')
const REAL = ${JSON.stringify(real)}, DIR = ${JSON.stringify(dir)}, MAC = ${MAC}
const is = (name) => existsSync(DIR + '/' + name)
let a = process.argv.slice(2)
if (a.includes('-version') || a.includes('-encoders') || a.includes('-filters') || a.includes('-bsfs')) {
  const r = spawnSync(REAL, a, { encoding: 'utf8' })
  process.stdout.write(r.stdout)
  if (!MAC && a.includes('-encoders')) console.log(' V....D h264_nvenc  a stand-in')
  if (!MAC && a.includes('-filters')) console.log(' ..C scale_cuda  V->V  a stand-in')
  process.exit(r.status)
}
appendFileSync(DIR + '/asked', JSON.stringify(a) + '\\n')
const all = a.join(' ')
const chip = a.includes('-hwaccel'), encoder = /h264_(nvenc|videotoolbox)/.test(all)
const fail = (why) => { console.error('[x] [error] ' + why); process.exit(1) }
if (!is('real')) {
  if (chip && (/Stubborn/.test(all) || (is('live-refuses') && all.includes('-f mpegts -i pipe:0')))) {
    fail('Impossible to convert between the formats supported by the filters')
  }
  if (encoder && /Stubborn Twice/.test(all)) fail('No capable devices found')
  // A chip that gets nowhere says so for every picture, and ffmpeg goes on to the end of the film
  if (chip && /Hopeless/.test(all)) {
    setInterval(() => console.error('[dec] [error] hardware accelerator failed to decode picture'), 5)
    return
  }
  a = a.filter((x, i) => !/^-hwaccel/.test(x) && !/^-hwaccel/.test(a[i - 1] ?? ''))
    .map((x) => (x === 'h264_nvenc' || x === 'h264_videotoolbox' ? 'libx264' : x === 'p4' ? 'ultrafast' : x))
    .map((x) => x.replace(/scale_(vt|cuda)=(w=.*?:h=.*?:)?format=(\\w+)/, (_, f, size, depth) =>
      (size ? 'scale=' + size.slice(0, -1) + ',' : '') + 'format=' + depth).replace('hwdownload,', ''))
  if (is('wrong-colours')) a = a.map((x) => x.replace('format=p010le,format=p010le', 'negate,format=p010le'))
}
const p = spawn(REAL, a, { stdio: 'inherit' })
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => p.kill(s))
p.on('exit', (code, sig) => process.exit(sig ? 255 : code))
`

let dir, films, server, provider, cookie = ''
let film = {}
/** How many more times the provider refuses its film */
let refuses = 0
let source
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
async function until (what, fn, ms = 25_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(100)
  }
}
const set = (name, on) => (on ? writeFileSync(join(dir, name), '') : rmSync(join(dir, name), { force: true }))
/** The formats the chip reads, once tried out anew */
async function triedOut () {
  await api('POST', '/api/admin/ffmpeg/recheck')
  return until('the chip is tried out', async () => (await api('GET', '/api/admin/settings')).ffmpeg.hwReads)
}
/** How each ffmpeg that had to do with `what` was to convert it, in order */
const asked = (what) => readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n').filter(Boolean)
  .map((l) => JSON.parse(l).join(' ')).filter((l) => l.includes(what) && / -c:v (h264_|libx264)/.test(l))
  .map((l) => (l.includes('-hwaccel') ? 'chip' : l.includes('libx264') ? 'processor' : 'encoder'))

function makeFilm (name, args, seconds = 2, size = '1280x720') {
  const r = run('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=25`, '-f', 'lavfi', '-i', 'sine=r=48000',
    '-t', String(seconds), ...args, '-c:a', 'aac', join(films, name),
  ])
  assert.equal(r.status, 0, r.stderr)
}
const X264 = ['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast']
/** Each picture made of two moments, a field each, as television sends them (give it twice the pictures) */
const FIELDS = ['-vf', 'tinterlace=interleave_top,fieldorder=tff', '-flags', '+ildct+ilme', ...X264]
/** How many of a video's pictures show two moments at once: a comb's teeth wherever something moves */
function combed (file) {
  const said = run('ffmpeg', ['-hide_banner', '-i', file, '-vf', 'idet', '-an', '-f', 'null', '-']).stderr
  // (it says so twice: before it has seen anything, and at the end)
  const [, top, bottom] = [...said.matchAll(/Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+)/g)].pop()
  return Number(top) + Number(bottom)
}
const X265 = ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error']

/** The whole converted film: its size, colours and how bright and colourful it is */
async function converted (name, quality = '480p') {
  const r = await fetch(
    `${base}/api/vod/movie/${encodeURIComponent(film[name].id)}/stream?mode=transcode&q=${quality}`,
    { headers: { cookie } }
  )
  const file = join(dir, 'out.mp4')
  writeFileSync(file, Buffer.from(await r.arrayBuffer()))
  return look(file)
}
function look (file) {
  const v = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]).stdout).streams
    ?.find((s) => s.codec_type === 'video')
  if (!v) return null
  const s = run('ffmpeg', [
    '-v', 'error', '-i', file, '-vf', 'signalstats,metadata=print:file=-', '-frames:v', '1', '-f', 'null', '-',
  ]).stdout
  const num = (k) => Number(new RegExp(`signalstats.${k}=([\\d.]+)`).exec(s)?.[1])
  return {
    codec: v.codec_name, pix: v.pix_fmt, width: v.width, height: v.height, trc: v.color_transfer,
    frames: Number(v.nb_read_frames ?? v.nb_frames) || 0, bright: num('YAVG'), colour: num('SATAVG'),
  }
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-chip-'))
  films = join(dir, 'films')
  mkdirSync(films)
  const ffmpeg = join(dir, 'ffmpeg-with-a-chip')
  const found = run('/bin/sh', ['-c', 'command -v ffmpeg']).stdout.trim()
  writeFileSync(ffmpeg, standIn(found, dir), { mode: 0o755 })
  writeFileSync(join(dir, 'asked'), '')
  makeFilm('Deep (2020).mkv', ['-pix_fmt', 'yuv420p10le', ...X265])
  makeFilm('Bright (2021).mkv', [
    '-vf', 'setparams=color_trc=bt709:color_primaries=bt709:colorspace=bt709:range=tv,zscale=t=linear:npl=100,'
      + 'format=gbrpf32le,zscale=p=bt2020,zscale=t=smpte2084:m=bt2020nc:r=tv,format=yuv420p10le',
    ...X265.slice(0, -1),
    'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    '-color_trc', 'smpte2084', '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc',
  ])
  for (const n of ['Stubborn (2001)', 'Stubborn Phone (2002)', 'Stubborn Twice (2003)', 'Hopeless (2004)']) {
    makeFilm(n + '.mkv', X264)
  }
  makeFilm('Upright.mp4', X264)
  const turned = run('ffmpeg', [
    '-v', 'error', '-display_rotation', '90', '-i', join(films, 'Upright.mp4'), '-c', 'copy',
    join(films, 'Sideways (2005).mp4'),
  ])
  assert.equal(turned.status, 0, turned.stderr)
  rmSync(join(films, 'Upright.mp4'))
  makeFilm('Fields (2007).mkv', FIELDS, 4)
  // A live channel, at the pace of one, and one whose picture comes as fields
  run('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25', '-f', 'lavfi', '-i', 'sine=r=48000', '-t', '10',
    ...X264, '-g', '25', '-c:a', 'aac', '-f', 'mpegts', join(dir, 'live.ts'),
  ])
  run('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=50', '-f', 'lavfi', '-i', 'sine=r=48000', '-t', '10',
    ...FIELDS, '-g', '25', '-c:a', 'aac', '-f', 'mpegts', join(dir, 'fields.ts'),
  ])
  const whole = readFileSync(join(dir, 'live.ts')), fields = readFileSync(join(dir, 'fields.ts'))
  provider = createServer((req, res) => {
    if (req.url === '/list.m3u') {
      const channel = (n) => `#EXTINF:-1 group-title="News",Channel ${n}\nhttp://127.0.0.1:${PROVIDER}/live/${n}.ts\n`
      const movie = `#EXTINF:-1 group-title="Films",Far (2006)\nhttp://127.0.0.1:${PROVIDER}/movie/u/p/1.mkv\n`
      res.end('#EXTM3U\n' + channel('One') + channel('Two') + channel('Three') + movie)
      return
    }
    if (req.url.endsWith('.mkv')) {
      if (refuses > 0) { refuses--; res.writeHead(458); res.end(); return }
      res.writeHead(200, { 'content-type': 'video/x-matroska' })
      res.end(readFileSync(join(films, 'Deep (2020).mkv')))
      return
    }
    res.writeHead(200, { 'content-type': 'video/mp2t' })
    const live = req.url.includes('Three') ? fields : whole
    const step = Math.floor(live.length / 100 / 188) * 188
    let at = 0
    const t = setInterval(() => {
      res.write(live.subarray(at, at + step))
      at = at + 2 * step > live.length ? 0 : at + step
    }, 100)
    res.on('close', () => clearInterval(t))
  })
  await new Promise((r) => provider.listen(PROVIDER, '127.0.0.1', r))
  server = spawn(process.execPath, [
    path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data'),
    '--ffmpeg', ffmpeg,
  ], { stdio: 'ignore' })
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', { hwaccel: CHIP })
  await api('POST', '/api/libraries', { name: 'Films', kind: 'movies', paths: [films], enabled: true })
  source = await api('POST', '/api/sources', {
    name: 'TV', type: 'm3u', enabled: true, url: `http://127.0.0.1:${PROVIDER}/list.m3u`, proxy: 'off', refresh: true,
  })
  const list = await until('the scan', async () => {
    const all = await api('GET', '/api/vod?kind=movie&group=all')
    return all.length === 9 && all
  })
  film = Object.fromEntries(list.map((m) => [m.name.replace(/ \(\d+\)$/, ''), m]))
})
beforeEach(() => { if (!skip) set('real', false) })
after(async () => {
  provider?.close()
  provider?.closeAllConnections()
  await cleanUp(server, dir)
})

test('a format the chip gets wrong is left to the processor', { skip }, async () => {
  set('wrong-colours', true)
  const reads = await triedOut()
  assert.ok(reads.includes('h264'), 'what it gets right is used')
  assert.ok(!reads.includes('hevc'), 'what comes back in the wrong colours is not')
  assert.equal((await converted('Deep')).height, 480)
  assert.deepEqual(asked('Deep'), ['encoder'])
  set('wrong-colours', false)
  assert.ok((await triedOut()).includes('hevc'), 'asked to look again, it finds that it works now')
})

test('what the chip can read is decoded and resized there', { skip }, async () => {
  const before = asked('Deep').length
  const out = await converted('Deep')
  assert.deepEqual([out.codec, out.pix, out.width, out.height], ['h264', 'yuv420p', 854, 480])
  assert.deepEqual(asked('Deep').slice(before), ['chip'])
  const { ffmpegRecent } = await api('GET', '/api/now')
  assert.match(ffmpegRecent.find((j) => /Deep/.test(j.label)).video, /at up to 480p.*decoded on the graphics chip/)
})

test('an HDR film is decoded there and made SDR as always', { skip }, async () => {
  const out = await converted('Bright')
  assert.deepEqual(asked('Bright'), ['chip'])
  assert.equal(out.trc, 'bt709')
  assert.ok(out.colour > 70, `colourful (${out.colour})`)
  assert.ok(out.bright > 90 && out.bright < 140, `as bright as it should be (${out.bright})`)
})

test('a film the chip refuses is converted another way, from then on at once', { skip }, async () => {
  assert.equal((await converted('Stubborn')).height, 480)
  assert.deepEqual(asked('Stubborn (2001)'), ['chip', 'encoder'])
  assert.equal((await converted('Stubborn')).height, 480)
  assert.deepEqual(asked('Stubborn (2001)'), ['chip', 'encoder', 'encoder'])
  // ...and the processor does it all when the chip won't encode it either
  assert.equal((await converted('Stubborn Twice')).height, 480)
  assert.deepEqual(asked('Stubborn Twice'), ['chip', 'encoder', 'processor'])
})

test('a chip that gets no picture out of a film is given up on', { skip }, async () => {
  const began = Date.now()
  assert.equal((await converted('Hopeless')).height, 480)
  assert.deepEqual(asked('Hopeless'), ['chip', 'encoder'])
  assert.ok(Date.now() - began < 10_000, 'without waiting for the end of the film')
})

test('a film for an iPhone is converted another way too', { skip }, async () => {
  const r = await fetch(
    `${base}/api/vod/movie/${encodeURIComponent(film['Stubborn Phone'].id)}/hls/index.m3u8?mode=transcode&lane=chip`,
    { headers: { cookie } }
  )
  const playlist = await r.text()
  assert.equal(r.status, 200, playlist)
  assert.match(playlist, /\.(ts|m4s)/)
  assert.deepEqual(asked('Stubborn Phone'), ['chip', 'encoder'])
})

test('a provider that refuses a film for a moment is asked again, and the chip not blamed', { skip }, async () => {
  const media = await api('GET', `/api/vod/movie/${encodeURIComponent(film.Far.id)}/media`)
  assert.equal(media.video.codec, 'hevc')
  // For some seconds: asked again without ffmpeg noticing
  refuses = 3
  assert.equal((await converted('Far')).height, 480)
  assert.equal(refuses, 0)
  assert.deepEqual(asked('/1.mkv'), ['chip'])
  // For longer than that: it is left alone, and ffmpeg not started over and over
  refuses = 100
  assert.equal(await converted('Far').catch(() => null), null)
  assert.ok(refuses > 90, `asked ${100 - refuses} times`)
  assert.deepEqual(asked('/1.mkv'), ['chip', 'chip'])
  const { why } = await api('POST', '/api/play/problem', { what: 'stopped', kind: 'movie', id: film.Far.id })
  assert.match(why, /all its streams are in use/)
  // And once it gives the film again, it plays, on the chip
  refuses = 0
  await api('POST', '/api/sources', source)
  assert.equal((await converted('Far')).height, 480)
  assert.deepEqual(asked('/1.mkv'), ['chip', 'chip', 'chip'])
  assert.deepEqual(asked('/movie/u/p/'), [], 'ffmpeg is not sent to the provider itself')
})

test('a video filmed sideways stays off the chip, and comes out upright', { skip }, async () => {
  const out = await converted('Sideways')
  assert.deepEqual(asked('Sideways'), ['encoder'])
  assert.ok(out.height > out.width, `upright (${out.width}x${out.height})`)
})

test('a film that comes as fields stays off the chip, and comes out as whole pictures', { skip }, async () => {
  assert.ok(combed(join(films, 'Fields (2007).mkv')) > 40, 'as it is, every picture shows two moments')
  await converted('Fields', '720p')
  assert.deepEqual(asked('Fields'), ['encoder'])
  assert.ok(combed(join(dir, 'out.mp4')) < 10, `whole pictures (${combed(join(dir, 'out.mp4'))} are not)`)
  // …and with no chip at all
  await api('PATCH', '/api/admin/settings', { hwaccel: 'none' })
  await converted('Fields', '720p')
  await api('PATCH', '/api/admin/settings', { hwaccel: CHIP })
  assert.deepEqual(asked('Fields'), ['encoder', 'processor'])
  assert.ok(combed(join(dir, 'out.mp4')) < 10, `whole pictures (${combed(join(dir, 'out.mp4'))} are not)`)
  // One that has whole pictures to begin with is left as it is
  await converted('Deep', '720p')
  assert.ok(!/bwdif|yadif/.test(readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n').pop()))
})

test('a live channel in a lower quality: on the chip, or another way', { skip }, async () => {
  const channels = await until('the channels', async () => {
    const l = await api('GET', '/api/channels')
    return l.length === 3 && l
  })
  const watch = async (name) => {
    const id = channels.find((c) => c.name === name).id
    const before = asked('-f mpegts -i pipe:0').length
    const plan = await api('POST', '/api/play', { kind: 'live', id, quality: '480p', caps: {}, lane: 'chip', turn: 1 })
    const tuner = await until(`${name} plays`, async () => {
      const t = (await api('GET', '/api/now')).tuners.find((x) => x.id === plan.tuner.id)
      return t?.bytes > 50_000 && t
    })
    assert.ok(tuner)
    await api('POST', `/api/admin/tuners/${plan.tuner.id}/stop`)
    return asked('-f mpegts -i pipe:0').slice(before)
  }
  assert.deepEqual(await watch('Channel One'), ['chip'])
  set('live-refuses', true)
  assert.deepEqual(await watch('Channel Two'), ['chip', 'encoder'])
  set('live-refuses', false)
  // One whose picture comes as fields says so in its stream: the processor reads it, and makes it whole
  assert.deepEqual(await watch('Channel Three'), ['encoder'])
  assert.match(readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n').pop(), /bwdif=[^"]*deint=interlaced/)
})

/** Chooses a chip (or none), and waits until what is being converted has been told */
async function choose (hwaccel) {
  const stop = new AbortController()
  const r = await fetch(base + '/api/events', { headers: { cookie }, signal: stop.signal })
  const told = (async () => {
    let text = ''
    for await (const d of r.body) if ((text += Buffer.from(d)).includes('"type":"converter"')) return true
  })().catch(() => false)
  await api('PATCH', '/api/admin/settings', { hwaccel })
  const heard = await Promise.race([told, sleep(3000)])
  stop.abort()
  return !!heard
}
/** Pictures as 32x18 grey thumbnails */
function pictures (file) {
  const r = spawnSync('ffmpeg', [
    '-v', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', 'scale=32:18:flags=area,format=gray',
    '-f', 'rawvideo', 'pipe:1',
  ], { maxBuffer: 1 << 28 })
  assert.equal(String(r.stderr), '', 'every picture can be decoded')
  return Array.from({ length: r.stdout.length / 576 }, (_, i) => r.stdout.subarray(i * 576, (i + 1) * 576))
}

test('another chip chosen: a channel goes over to it, and not a picture is lost', { skip }, async () => {
  const id = (await api('GET', '/api/channels')).find((c) => c.name === 'Channel One').id
  const before = asked('-f mpegts -i pipe:0').length
  const plan = await api('POST', '/api/play', { kind: 'live', id, quality: '480p', caps: {}, lane: 'over', turn: 1 })
  const stop = new AbortController()
  const pieces = []
  const reading = (async () => {
    const r = await fetch(`${base}/api/tuners/${plan.tuner.id}/stream?offset=0&v=${plan.viewer}`, {
      headers: { cookie }, signal: stop.signal,
    })
    for await (const d of r.body) pieces.push(Buffer.from(d))
  })().catch(() => undefined)
  const runs = () => asked('-f mpegts -i pipe:0').slice(before)
  const size = () => pieces.reduce((n, p) => n + p.length, 0)
  const more = async (what) => { const had = size(); await until(what, async () => size() > had + 150_000) }
  await more('it plays')
  assert.ok(await choose('none'), 'players are told')
  await until('the processor takes over', async () => runs().length === 2)
  await more('it goes on')
  await choose(CHIP)
  await until('the chip takes over', async () => runs().length === 3)
  await more('it goes on again')
  assert.deepEqual(runs(), ['chip', 'processor', 'chip'])
  const t = await api('GET', `/api/tuners/${plan.tuner.id}`)
  assert.deepEqual([t.status, t.discontinuities, t.reconnects], ['live', [], 0])
  stop.abort()
  await reading
  await api('POST', `/api/admin/tuners/${plan.tuner.id}/stop`)

  // Which picture of the channel each one is: one after the other, until the channel starts over
  const file = join(dir, 'over.ts')
  const all = Buffer.concat(pieces)
  // (up to where a picture begins: the reading stopped in the middle of one)
  const begins = (o) => (all[o + 1] & 0x40) && all.subarray(o, o + 188).includes(Buffer.from([0, 0, 1, 0xe0]))
  let end = all.length - (all.length % 188) - 188
  while (!begins(end)) end -= 188
  writeFileSync(file, all.subarray(0, end))
  const of = pictures(join(dir, 'live.ts'))
  const unlike = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) n += (a[i] - b[i]) ** 2; return n }
  const order = pictures(file).slice(0, -2).map((p) => {
    let best = 0, least = Infinity
    of.forEach((q, i) => { const n = unlike(p, q); if (n < least) { least = n; best = i } })
    return best
  })
  const jumps = order.map((n, i) => [order[i - 1], n]).slice(1)
    .filter(([a, b]) => b !== a + 1 && !(a > 220 && b < 5))
  assert.ok(order.length > 100, `${order.length} pictures`)
  assert.deepEqual(jumps, [])
  // …and the times go on evenly, for the sound as well
  for (const kind of ['v', 'a']) {
    const times = run('ffprobe', [
      '-v', 'error', '-select_streams', kind, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file,
    ]).stdout.split('\n').map(parseFloat).filter(Number.isFinite).sort((a, b) => a - b)
    const gap = Math.max(...times.slice(1).map((x, i) => x - times[i]))
    assert.ok(gap < (kind === 'v' ? 0.2 : 0.4), `no hole (${kind}: ${gap.toFixed(3)} s)`)
  }
})

test('another chip chosen: films are asked for again, and nobody is bothered for anything else', { skip }, async () => {
  const before = asked('Deep').length
  const hls = async () => {
    const r = await fetch(
      `${base}/api/vod/movie/${encodeURIComponent(film.Deep.id)}/hls/index.m3u8?mode=transcode&q=480p&t=0&lane=p`,
      { headers: { cookie } }
    )
    assert.equal(r.status, 200, await r.text())
  }
  await hls()
  await hls()
  assert.deepEqual(asked('Deep').slice(before), ['chip'], 'the same stream for the same question')
  assert.ok(await choose('none'))
  await hls()
  assert.deepEqual(asked('Deep').slice(before), ['chip', 'processor'], 'the old one is not given out again')
  // The same choice once more, and another one only passed on the way back to it
  assert.equal(await choose('none'), false)
  await api('PATCH', '/api/admin/settings', { hwaccel: CHIP })
  assert.equal(await choose('none'), false)
  assert.ok(await choose(CHIP))
})

test('the real chip gives the same picture', { skip: skip || (!real && 'no graphics chip here') }, async () => {
  const byStandIn = { deep: await converted('Deep'), bright: await converted('Bright') }
  set('real', true)
  const reads = await triedOut()
  if (!reads.includes('hevc')) return
  const before = asked('Deep').length
  const deep = await converted('Deep'), bright = await converted('Bright')
  assert.deepEqual(asked('Deep').slice(before), ['chip'])
  for (const [got, want] of [[deep, byStandIn.deep], [bright, byStandIn.bright]]) {
    assert.deepEqual([got.width, got.height, got.trc], [want.width, want.height, want.trc])
    assert.ok(Math.abs(got.bright - want.bright) < 4, `as bright (${got.bright}, ${want.bright})`)
    assert.ok(Math.abs(got.colour - want.colour) < 6, `as colourful (${got.colour}, ${want.colour})`)
  }
  set('real', false)
  assert.ok(!existsSync(join(dir, 'real')))
})

// HDR films converted to H.264 come out as SDR (BT.709) with their colours, in the stream for
// browsers and in the HLS for iPhones; SDR films come out as before. And an HDR film whose HEVC
// is copied for an iPhone comes straight as its segments, short ones.
//   npm test   (npm run build first; needs ffmpeg with libx264, zscale and tonemap)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7757
const base = `http://127.0.0.1:${SERVER}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const path = (p) => fileURLToPath(new URL(p, import.meta.url))

const listed = (what) => spawnSync('ffmpeg', ['-hide_banner', `-${what}`], { encoding: 'utf8' }).stdout ?? ''
const filters = listed('filters')
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 ? 'needs ffmpeg'
  : !/\blibx264\b/.test(listed('encoders')) ? 'needs ffmpeg with libx264'
    : !/\szscale\s/.test(filters) || !/\stonemap\s/.test(filters) ? 'needs ffmpeg with zscale and tonemap'
      : false
// The copied-HEVC test also needs an HEVC encoder to make its film with
const hasX265 = !skip && /\blibx265\b/.test(listed('encoders'))

let dir, films, server, cookie = ''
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
    if (await fn().catch(() => false)) return
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(250)
  }
}

/**
 * A test picture as an HDR film would carry it: the colour bars worked out as light (white at
 * 100 nits, as a film's paper-white is) and written with the HDR transfer, in 10 bits. Shown as it
 * is on an SDR screen it looks grey; made SDR again it should look much like the bars.
 */
function makeFilm (file, trc) {
  const hdr = trc
    ? [
        'setparams=color_trc=bt709:color_primaries=bt709:colorspace=bt709:range=tv',
        'zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt2020',
        `zscale=t=${trc}:m=bt2020nc:r=tv`, 'format=yuv420p10le',
      ]
    : ['format=yuv420p']
  const tags = trc ? ['-color_trc', trc, '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc'] : []
  const r = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25', '-f', 'lavfi', '-i', 'sine=r=48000', '-t', '4',
    '-vf', hdr.join(','), '-c:v', 'libx264', '-preset', 'ultrafast', ...tags, '-c:a', 'aac', file,
  ], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

/**
 * An HDR10 film in HEVC whose keyframes are 10 s apart, as films' often are: copied into HLS
 * segments from keyframe to keyframe, an iPhone would never show it.
 */
function makeLongGopFilm (file) {
  const r = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25', '-f', 'lavfi', '-i', 'sine=r=48000', '-t', '30',
    '-pix_fmt', 'yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast',
    '-x265-params',
    'log-level=error:keyint=250:min-keyint=250:scenecut=0:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    '-color_trc', 'smpte2084', '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc', '-tag:v', 'hvc1',
    '-c:a', 'aac', file,
  ], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

/** What a video says about its colours, and how bright and colourful its first picture is */
function look (file) {
  const p = spawnSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=color_transfer,color_primaries,color_space', '-of', 'json', file,
  ], { encoding: 'utf8' })
  const s = JSON.parse(p.stdout).streams[0]
  const stats = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', file, '-vf',
    'format=yuv420p,signalstats,metadata=print:file=-', '-frames:v', '1', '-f', 'null', '-',
  ], { encoding: 'utf8' }).stdout
  const num = (k) => Number(new RegExp(`${k}=([\\d.]+)`).exec(stats)?.[1])
  return {
    trc: s.color_transfer,
    primaries: s.color_primaries,
    space: s.color_space,
    brightness: num('YAVG'),
    colour: num('SATAVG'),
  }
}

let movies
before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-hdr-'))
  films = join(dir, 'films')
  mkdirSync(films)
  makeFilm(join(films, 'Bright Film (2020).mp4'), 'smpte2084')
  makeFilm(join(films, 'Broadcast Film (2021).mp4'), 'arib-std-b67')
  makeFilm(join(films, 'Plain Film (2019).mp4'), null)
  if (hasX265) makeLongGopFilm(join(films, 'Long Film (2022).mp4'))
  const count = hasX265 ? 4 : 3
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('POST', '/api/libraries', { name: 'Films', kind: 'movies', paths: [films], enabled: true })
  await until('the scan', async () => (await api('GET', '/api/vod?kind=movie&group=all')).length === count)
  movies = Object.fromEntries((await api('GET', '/api/vod?kind=movie&group=all')).map((m) => [m.name.split(' ')[0], m]))
})
after(() => cleanUp(server, dir))

/** The whole converted stream of a film, saved to a file */
async function converted (m, name) {
  const r = await fetch(`${base}/api/vod/movie/${encodeURIComponent(m.id)}/stream?mode=transcode`, {
    headers: { cookie },
  })
  assert.equal(r.status, 200)
  const file = join(dir, name)
  writeFileSync(file, Buffer.from(await r.arrayBuffer()))
  return file
}

test('an HDR film converted for a browser comes out as SDR, with its colours', { skip }, async () => {
  assert.equal((await api('GET', `/api/vod/movie/${encodeURIComponent(movies.Bright.id)}/media`)).video.hdr, true)
  const original = look(join(films, 'Bright Film (2020).mp4'))
  // (what was wrong: shown as SDR, the HDR picture is grey)
  assert.equal(original.trc, 'smpte2084')
  assert.ok(original.colour < 40, `the HDR picture as it is looks grey (${original.colour})`)
  for (const [m, name] of [[movies.Bright, 'pq.mp4'], [movies.Broadcast, 'hlg.mp4']]) {
    const out = look(await converted(m, name))
    assert.deepEqual([out.trc, out.primaries, out.space], ['bt709', 'bt709', 'bt709'], name)
    // The bars are about 113 colourful and 125 bright as SDR; grey would be about 23
    assert.ok(out.colour > 70, `${name}: colourful again (${out.colour})`)
    assert.ok(out.brightness > 90 && out.brightness < 140, `${name}: about as bright as the bars (${out.brightness})`)
  }
  const now = await api('GET', '/api/now')
  assert.ok(now.ffmpegRecent.some((j) => /HDR made SDR/.test(j.video)), 'Activity says what was done')
})

test('an SDR film converts as before', { skip }, async () => {
  const out = look(await converted(movies.Plain, 'sdr.mp4'))
  assert.notEqual(out.trc, 'smpte2084')
  assert.ok(out.colour > 100, `colours as they were (${out.colour})`)
  const now = await api('GET', '/api/now')
  const job = now.ffmpegRecent.find((j) => /Plain Film/.test(j.label))
  assert.ok(job && !/HDR/.test(job.video) && !/tonemap/.test(job.command))
})

test('an HDR film converted for an iPhone (HLS) comes out as SDR too', { skip }, async () => {
  const r = await fetch(
    `${base}/api/vod/movie/${encodeURIComponent(movies.Bright.id)}/hls/index.m3u8?mode=transcode&lane=hdr`,
    { headers: { cookie } }
  )
  const playlist = await r.text()
  assert.equal(r.status, 200, playlist)
  const seg = playlist.split('\n').find((l) => l && !l.startsWith('#'))
  const s = await fetch(base + seg)
  assert.equal(s.status, 200)
  const file = join(dir, 'segment.ts')
  writeFileSync(file, Buffer.from(await s.arrayBuffer()))
  const out = look(file)
  assert.deepEqual([out.trc, out.primaries, out.space], ['bt709', 'bt709', 'bt709'])
  assert.ok(out.colour > 70, `colourful again (${out.colour})`)
})

test(
  'an HDR film copied for an iPhone comes as its 2 s segments, not declared',
  { skip: skip || (!hasX265 && 'needs ffmpeg with libx265') },
  async () => {
    const get = async (u) => {
      const r = await fetch(base + u, { headers: { cookie } })
      const text = await r.text()
      assert.equal(r.status, 200, text)
      return text
    }
    // The segments' playlist itself: an iPhone given HDR declared in a playlist above it never started
    const url = `/api/vod/movie/${encodeURIComponent(movies.Long.id)}/hls/index.m3u8?mode=remux&lane=long`
    let pl = ''
    await until('six segments', async () => (((pl = await get(url)).match(/#EXTINF/g) ?? []).length >= 6))
    assert.doesNotMatch(pl, /#EXT-X-STREAM-INF/)
    // Its keyframes are 10 s apart. Segments that long an iPhone fetches over and over and never shows.
    const lengths = [...pl.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]))
    for (const len of lengths.slice(0, -1)) {
      assert.ok(len > 1.5 && len < 2.5, `a segment of ${len} s: ${lengths.join(', ')}`)
    }
    assert.match(pl, /#EXT-X-TARGETDURATION:2\n/)
    // Most start between keyframes, so the playlist may not say each segment stands alone
    assert.doesNotMatch(pl, /INDEPENDENT-SEGMENTS/)
    // The picture is copied, not converted
    const seg = pl.split('\n').find((l) => l && !l.startsWith('#'))
    assert.equal((await fetch(base + seg)).status, 200)
    const now = await api('GET', '/api/now')
    const job = [...now.ffmpeg, ...now.ffmpegRecent].find((j) => /Long Film/.test(j.label))
    assert.ok(job && /-c:v copy/.test(job.command), job?.command)
  }
)

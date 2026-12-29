// The subtitles of a film on this computer as a player gets them (stream/vod.ts, subStretch.ts), what is said of its
// picture (Dolby Vision of the kind only one filter reads), a file that grows while it is sent (stream/send.ts), and
// a film that is stopped on one of a profile's devices.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const src = (name) => JSON.stringify(fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url)))
const LONG = 600
let dir, m, app, vod

const stamp = (s) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',')
const lines = (at, text) => at.map((s, i) => `${i + 1}\n${stamp(s)} --> ${stamp(s + 1)}\n${text} ${s}\n`).join('\n')
const film = (file, over = {}) => ({
  kind: 'movie', id: file, title: 'Film', input: join(dir, file), local: true, sourceId: 'lib:x', ext: 'mkv',
  duration: LONG, ...over,
})

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-filmsubs-'))
  const out = join(dir, 'subs.mjs')
  buildSync({
    stdin: {
      contents: ['app', 'stream/vod', 'stream/subs', 'stream/subStretch', 'stream/send', 'stream/encode',
        'stream/vodInfo', 'stream/ffmpeg', 'stream/probe'].map((f) => `export * from ${src(f)}`).join('\n'),
      resolveDir: dir,
    },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url)" },
  })
  m = await import(pathToFileURL(out))
  app = new m.App({ dataDir: join(dir, 'data'), log: () => undefined })
  vod = new m.Vod(app, {})
  if (skip) return
  // Ten minutes, with a line at 5 s and one near the end: nothing in between tells ffmpeg how far it has come
  writeFileSync(join(dir, 'sparse.srt'), lines([5, 590], 'line'))
  writeFileSync(join(dir, 'often.srt'), lines([...Array(290)].map((_, i) => i * 2), 'line'))
  const made = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=10', '-i', join(dir, 'sparse.srt'),
    '-i', join(dir, 'often.srt'), '-t', String(LONG), '-map', '0:v', '-map', '1:s', '-map', '2:s',
    '-c:v', 'mpeg4', '-b:v', '2M', '-g', '20', '-c:s', 'srt', join(dir, 'film.mkv'),
  ])
  assert.equal(made.status, 0, String(made.stderr))
})
after(async () => {
  app?.events.close()
  app?.db.close?.()
  rmSync(dir, { recursive: true, force: true })
})

/** One request to a server that answers with `handle` */
async function asked (query, handle) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    Promise.resolve(handle({ req, res, query: url.searchParams, user: { id: 'u' }, ip: '::1' }))
      .catch((e) => { res.writeHead(e.status ?? 500).end(e.message) })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/?${query}`)
    return { status: r.status, to: Number(r.headers.get('x-subs-to')), text: await r.text() }
  } finally { server.close(); server.closeAllConnections() }
}

test('a stretch of a Matroska film: its lines, at the film\'s own times, and how far it goes', { skip }, async () => {
  const it = film('film.mkv')
  const often = await asked('kept=1&t=300', (ctx) => vod.subs.serve(ctx, it, 1))
  const starts = [...often.text.matchAll(/(\d\d):(\d\d)\.\d{3} -->/g)].map((x) => Number(x[1]) * 60 + Number(x[2]))
  assert.ok(starts.includes(302), often.text.slice(0, 200))
  assert.ok(often.to > 340 && often.to <= 360, `as far as ${often.to}`)
  assert.ok(starts.includes(Math.floor(often.to / 2) * 2 - 4), 'all that it says it has')
  assert.ok(Math.max(...starts) < 380, `and not the rest of the film (${Math.max(...starts)})`)
  // The end of the film is read to its end
  const last = await asked('kept=1&t=560', (ctx) => vod.subs.serve(ctx, it, 0))
  assert.match(last.text, /09:50\.000 --> 09:51\.000\nline 590/)
  assert.equal(last.to, 620)
  assert.deepEqual(m.finished.filter((j) => j.error), [], 'nothing of this is a fault worth a line in the log')
})

test('and no more of the file is read than that, however far off the next line is', { skip }, async () => {
  const file = join(dir, 'film.mkv')
  const part = await m.stretchOf(file, 60, LONG)
  const r = await fetch(part.address, { headers: { range: 'bytes=0-' } })
  assert.equal(r.headers.get('content-range'), `bytes 0-${statSync(file).size - 1}/${statSync(file).size}`)
  let got = 0
  await assert.rejects(async () => { for await (const d of r.body) got += d.length }, 'broken off, not ended')
  const share = got / statSync(file).size
  assert.ok(share > 0.15 && share < 0.25, `${(share * 100).toFixed(0)}% of it for the first two minutes of ten`)
  assert.equal((await fetch(part.address)).status, 404, 'and that was all: ffmpeg looks for more behind it')
  part.done()
})

test('subtitle files in the way they were written before UTF-8', { skip }, async () => {
  writeFileSync(join(dir, 'old.fr.srt'), Buffer.from(lines([1, 3], 'Ça a été'), 'latin1'))
  // "Привет" as Windows wrote it
  const hello = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
  writeFileSync(join(dir, 'old.ru.srt'), Buffer.concat([Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'), hello]))
  writeFileSync(join(dir, 'old.sv.srt'), lines([1], 'Räksmörgås'))
  const it = film('old.mkv', { media: { video: {} } })
  const said = async (n) => (await asked('', (ctx) => vod.subs.serve(ctx, it, n))).text
  assert.match(await said(0), /Ça a été 1\n[^]*Ça a été 3/)
  assert.match(await said(1), /Привет/)
  assert.match(await said(2), /Räksmörgås/)
})

test('only what ffmpeg could not read is changed', () => {
  assert.equal(m.oldText(Buffer.from('déjà vu')), undefined)
  assert.equal(m.oldText(Buffer.from('\ufeffdéjà', 'utf16le')), undefined)
  assert.equal(m.oldText(Buffer.from('déjà', 'latin1')), 'déjà')
  assert.equal(m.oldText(Buffer.from([0xb9]), 'pl'), 'ą')
})

test('letters that come in two halves', async () => {
  const move = m.vttFrom(0)
  const text = Buffer.from('WEBVTT\n\n00:01.000 --> 00:02.000\nПривет\n')
  let out = ''
  move.on('data', (d) => { out += d })
  const at = text.indexOf('Привет') + 1
  move.write(text.subarray(0, at))
  move.end(text.subarray(at))
  await new Promise((r) => move.on('end', r))
  assert.match(out, /Привет/)
})

test('the language of a subtitle file, by its code or its name', () => {
  const lang = (tag) => m.sidecars('/f/Film.mkv', [`Film.${tag}.srt`])[0].lang
  assert.deepEqual(['swe', 'sv', 'Swedish', 'jpn', 'cze', 'eng', 'French', 'new', 'hd', 'xyz'].map(lang),
    ['sv', 'sv', 'sv', 'ja', 'cs', 'en', 'fr', undefined, undefined, undefined])
  assert.deepEqual(['sv', 'cze', 'eng', 'und', 'qqq'].map(m.langName), ['Swedish', 'Czech', 'English', '', 'QQQ'])
})

test('Dolby Vision with nothing ordinary underneath is converted by the filter that can read it', async () => {
  const video = { codec: 'hevc', pixFmt: 'yuv420p10le', width: 3840, height: 2160, interlaced: false, dolby5: true }
  const { filters } = m.ff()
  const had = filters.has('tonemapx')
  const plan = () => {
    writeFileSync(join(dir, 'dv.mp4'), 'x')
    const it = film('dv.mp4', { ext: 'mp4', media: { container: 'mov,mp4', video, audio: [] } })
    return vod.plans.of(it, { video: ['h264', 'hevc', 'hevc-10'], audio: ['aac'], containers: ['mp4'] }, {})
  }
  const args = () => m.videoEncodeArgs(app.settings, undefined, { video }).args.join(' ')
  filters.add('tonemapx')
  assert.match(args(), /min\(1080,ih\).*tonemapx=.*format=yuv420p/)
  if (!skip) assert.equal((await plan()).mode, 'transcode')
  filters.delete('tonemapx')
  assert.doesNotMatch(args(), /tonemapx/)
  if (!skip) assert.equal((await plan()).type, 'direct', 'without it: as it always was')
  if (had) filters.add('tonemapx')
  assert.ok(m.mayBeDolby5({ codec: 'hevc', pixFmt: 'yuv420p10le' }), 'looked at before anybody asked')
  assert.ok(!m.mayBeDolby5(video))
})

test('a file that grows while it is sent: as much as was said, and no more', async () => {
  const file = join(dir, 'grows.ts')
  writeFileSync(file, Buffer.alloc(8e6, 71))
  const server = createServer((req, res) => { void m.sendFile({ req, res }, file, 'video/mp2t') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const growing = setInterval(() => appendFileSync(file, Buffer.alloc(1e6, 71)), 2)
  const { length, got } = await new Promise((resolve) => {
    let length = 0, got = 0
    const c = connect(server.address().port, '127.0.0.1', () => c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'))
    c.on('data', (d) => {
      if (!length) {
        const end = d.indexOf('\r\n\r\n')
        length = Number(/content-length: (\d+)/i.exec(d.subarray(0, end))[1])
        got = d.length - end - 4
      } else got += d.length
    })
    setTimeout(() => { c.destroy(); resolve({ length, got }) }, 700)
  })
  clearInterval(growing)
  server.close()
  assert.ok(length >= 8e6)
  assert.equal(got, length)
})

test('a film stopped on one device goes on on the other, unless a recording needs its stream', () => {
  /** What each device's page heard */
  const heard = { tv: [], phone: [] }
  for (const device of Object.keys(heard)) {
    const res = { writeHead () {}, on () {}, end () {}, destroy () {}, writableLength: 0, write: (t) => {
      const said = /^data: (.*)/.exec(t)
      if (said && JSON.parse(said[1]).type === 'stopped') heard[device].push(JSON.parse(said[1]))
    } }
    app.events.attach(res, 'u', { type: 'hello', serverId: 's', version: '1' }, { device })
  }
  const it = film('both.mkv')
  const ctx = (device) => ({
    user: { id: 'u', name: 'U' }, device, ip: '::1', query: new URLSearchParams(), req: { headers: {} },
    res: { on () {}, destroy () { this.destroyed = true } },
  })
  const plays = { tv: ctx('tv'), phone: ctx('phone') }
  const on = (d) => vod.watching.session(plays[d], it, 'direct')
  const mayGoOn = (d) => { try { vod.watching.checkBlocked(plays[d], it); return true } catch { return false } }
  vod.watching.stopSession(on('tv').id, 'Ann')
  on('phone')
  assert.deepEqual([heard.tv.length, heard.phone.length], [1, 0])
  assert.deepEqual([mayGoOn('tv'), mayGoOn('phone')], [false, true])
  assert.deepEqual([!!plays.tv.res.destroyed, !!plays.phone.res.destroyed], [true, false])
  vod.watching.endWatched(vod.watching.watched(it.sourceId), 'It was needed.')
  assert.ok(heard.tv.length > 1 && heard.phone.length > 0)
  assert.deepEqual([mayGoOn('tv'), mayGoOn('phone')], [false, false])
})

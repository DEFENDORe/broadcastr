// Integration tests: a fake IPTV provider + the built server (npm run build first; needs ffmpeg).
//   npm test

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PROVIDER = 9931
const SERVER = 7731
const base = `http://127.0.0.1:${SERVER}`
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

let provider, server, dataDir, cookie = ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api (method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  const set = r.headers.get('set-cookie')
  if (set) cookie = set.split(';')[0]
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function waitFor (fn, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(300)
  }
}

/** Reads n bytes of a stream (and then lets go of it). */
async function readBytes (url, n) {
  const ctl = new AbortController()
  const r = await fetch(url, { headers: { cookie }, signal: ctl.signal })
  assert.equal(r.status, 200)
  const reader = r.body.getReader()
  let got = 0
  while (got < n) {
    const { value, done } = await reader.read()
    if (done) break
    got += value.length
  }
  ctl.abort()
  return got
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'bcr-test-'))
  provider = spawn(
    process.execPath,
    [
      join(root, 'scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--max',
      '2',
      '--adult',
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider'),
    ],
    { stdio: 'ignore' }
  )
  server = spawn(
    process.execPath,
    [
      join(root, 'packages/server/dist/server.mjs'),
      '--port',
      String(SERVER),
      '--host',
      '127.0.0.1',
      '--data',
      join(dataDir, 'server'),
    ],
    { stdio: 'ignore' }
  )
  await waitFor(() => fetch(base + '/api/status').then((r) => r.ok))
  // The fake provider makes its test videos with ffmpeg the first time (cached afterwards)
  await waitFor(() => fetch(`http://127.0.0.1:${PROVIDER}/stats`).then((r) => r.ok), 300_000)
})

after(async () => {
  provider?.kill()
  await cleanUp(server, dataDir)
})

test('first run: setup creates the admin', async () => {
  const s = await api('GET', '/api/status')
  assert.equal(s.app, 'broadcastr')
  assert.equal(s.setup, true)
  const me = await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  assert.ok(me)
  assert.match(cookie, /bcr_session=/)
  await assert.rejects(api('POST', '/api/setup', { name: 'Again' }), /409/)
})

test('importing an Xtream source', async () => {
  await api('POST', '/api/sources', {
    name: 'Fake',
    type: 'xtream',
    enabled: true,
    server: `http://127.0.0.1:${PROVIDER}`,
    username: 'demo',
    password: 'demo',
    proxy: 'off',
    refresh: true,
  })
  const chans = await waitFor(async () => { const c = await api('GET', '/api/channels'); return c.length >= 4 && c })
  assert.ok(chans.some((c) => c.name.includes('Movie Max')))
  const movies = await waitFor(async () => { const m = await api('GET', '/api/vod?kind=movie'); return m.length && m })
  assert.ok(movies.length >= 3)
})

test('what a provider offers: asked before it is saved, and kept by the import', async () => {
  const login = { type: 'xtream', server: `http://127.0.0.1:${PROVIDER}`, username: 'demo', password: 'demo' }
  const before = (await api('GET', '/api/sources')).length
  const found = await api('POST', '/api/sources/offers', login)
  const live = { channels: 5, guide: 5, catchup: 1, catchupDays: 3 }
  assert.deepEqual(found.offers, { live, movies: { groups: 2 }, series: { groups: 1 }, formats: ['ts', 'm3u8'] })
  assert.equal(found.account.maxConnections, 2)
  assert.equal((await api('GET', '/api/sources')).length, before, 'asking saves nothing')
  await assert.rejects(api('POST', '/api/sources/offers', { ...login, password: 'wrong' }), /didn't accept that username/)
  await assert.rejects(api('POST', '/api/sources/offers', { type: 'm3u', url: 'http://127.0.0.1/x' }), /400/)
  const stranger = await fetch(base + '/api/sources/offers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(login),
  })
  assert.equal(stranger.status, 401)
  // The import counts the films and series too
  const saved = await waitFor(async () => (await api('GET', '/api/sources')).find((s) => s.name === 'Fake' && s.offers))
  assert.deepEqual(saved.offers.live, live)
  assert.ok(saved.offers.movies.total >= 4)
  assert.equal(saved.offers.series.total, 1)
})

test('two viewers of one channel share one provider connection', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const chans = await api('GET', '/api/channels')
  const ch = chans.find((c) => c.name.includes('News 24 HD')) ?? chans[0]
  const a = await api('POST', '/api/play', { kind: 'live', id: ch.id })
  const b = await api('POST', '/api/play', { kind: 'live', id: ch.id })
  assert.equal(a.type, 'tuner')
  assert.equal(a.tuner.id, b.tuner.id)
  const [x, y] = await Promise.all([readBytes(base + a.streamUrl, 200_000), readBytes(base + b.streamUrl, 200_000)])
  assert.ok(x >= 200_000 && y >= 200_000)
  const stats = await (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).json()
  assert.equal(stats.open, 1, 'only one connection to the provider')
})

test('Dolby movie is remuxed with AAC audio for browsers', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  await sleep(1500) // let the tuner's provider slot settle
  const movies = await api('GET', '/api/vod?kind=movie')
  const dolby = movies.find((m) => /dolby/i.test(m.name)) ?? movies.find((m) => m.ext === 'mkv')
  assert.ok(dolby, 'fake provider has a Dolby movie')
  const plan = await api('POST', '/api/play', {
    kind: 'movie',
    id: dolby.id,
    caps: { video: ['h264'], audio: ['aac', 'mp3'], containers: ['mp4'], hls: false },
  })
  assert.notEqual(plan.type, 'direct')
  // A browser that plays Dolby plays it in an MP4: from a Matroska file it comes without sound, or not at all
  if (dolby.ext === 'mkv') {
    const edge = await api('POST', '/api/play', {
      kind: 'movie',
      id: dolby.id,
      caps: { video: ['h264'], audio: ['aac', 'mp3', 'ac3', 'eac3'], containers: ['mp4', 'mkv'], hls: false },
    })
    assert.notEqual(edge.type, 'direct')
    // …and a TV app's own player plays it there as well, and any of its sound tracks
    const own = { video: ['h264'], audio: ['aac', 'ac3', 'eac3'], containers: ['mp4', 'mkv'], own: true }
    const ask = (caps, more) => api('POST', '/api/play', { kind: 'movie', id: dolby.id, caps, ...more })
    assert.equal((await ask(own)).type, 'direct')
    const second = await ask(own, { audio: 1 })
    assert.deepEqual([second.type, second.audio], ['direct', 1])
    // A chip that can't show a picture so large gets a smaller one; nonsense about that says nothing
    const small = await ask({ ...own, tallest: { h264: 100 } })
    assert.equal(small.mode, 'transcode')
    assert.match(small.url, /q=720p/)
    assert.equal((await ask({ ...own, tallest: { h264: 1088 } })).type, 'direct')
    assert.equal((await ask({ ...own, tallest: 'rubbish' })).type, 'direct')
  }
})

test('a player says what went wrong, and it is in the log', async () => {
  const told = {
    what: 'stood still',
    detail: 'at http://provider.example/user/secret/1.ts\nline two',
    kind: 'live',
    id: 'nothing like it',
    at: -4,
    how: 'tuner',
  }
  assert.deepEqual(await api('POST', '/api/play/problem', told), {})
  const lines = (await api('GET', '/api/admin/logs?tail=200')).map((l) => l.msg).filter((m) =>
    m.includes('stood still'))
  assert.equal(lines.length, 1)
  assert.ok(!/secret|\n/.test(lines[0]), 'no addresses, and one line')
  const stranger = await fetch(base + '/api/play/problem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(told),
  })
  assert.equal(stranger.status, 401)
})

test(
  'a full provider answers at once, offering the channels already playing',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    const chans = await api('GET', '/api/channels')
    // two channels with someone watching = both of the account's connections
    const a = await api('POST', '/api/play', { kind: 'live', id: chans[0].id })
    const b = await api('POST', '/api/play', { kind: 'live', id: chans[1].id })
    await Promise.all([readBytes(base + a.streamUrl, 50_000), readBytes(base + b.streamUrl, 50_000)])
    const t0 = Date.now()
    const r = await fetch(base + '/api/play', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ kind: 'live', id: chans[2].id }),
    })
    const body = await r.json()
    assert.equal(r.status, 409)
    assert.equal(body.code, 'connection_limit')
    assert.ok(Date.now() - t0 < 1500, `answered in ${Date.now() - t0} ms`)
    assert.ok(body.busy.length >= 2, 'lists the channels that are playing')

    // an admin stops one: its player is refused if it tries to reconnect by itself, but can start it again
    await api('POST', `/api/admin/tuners/${a.tuner.id}/stop`)
    const st = await fetch(`${base}/api/tuners/${a.tuner.id}`, { headers: { cookie } })
    assert.equal(st.status, 410)
    assert.equal((await st.json()).code, 'stopped')
    await assert.rejects(api('POST', '/api/play', { kind: 'live', id: chans[0].id, auto: true }), /403/)
    const again = await api('POST', '/api/play', { kind: 'live', id: chans[0].id })
    assert.equal(again.type, 'tuner')
  }
)

test('a malformed address does not take the server down', async () => {
  const net = await import('node:net')
  await new Promise((resolve) => {
    const c = net.connect(SERVER, '127.0.0.1', () => {
      c.write('GET /%E0%A4%A HTTP/1.1\r\nHost: x\r\n\r\n')
      setTimeout(() => { c.destroy(); resolve() }, 300)
    })
  })
  assert.equal((await fetch(base + '/api/status')).status, 200)
})

test('ffmpeg status lists where it looked', async () => {
  const f = await api('POST', '/api/admin/ffmpeg/recheck')
  assert.equal(typeof f.ok, 'boolean')
  assert.ok(Array.isArray(f.tried))
})

test(
  'other apps: Xtream Codes login, playlist, guide and streams',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    await sleep(1500)
    const info = await api('GET', '/api/out/info')
    const { username, password } = info.xtream
    const x = (q) => fetch(`${base}/player_api.php?username=${username}&password=${password}${q}`).then((r) => r.json())
    assert.equal((await x('')).user_info.auth, 1)
    assert.equal(
      (await fetch(`${base}/player_api.php?username=${username}&password=wrong`).then((r) => r.json())).user_info.auth,
      0
    )
    const live = await x('&action=get_live_streams')
    assert.ok(live.length >= 4)
    const movies = await x('&action=get_vod_streams')
    assert.ok(movies.length >= 3)
    const m3u = await fetch(info.m3u.replace(/^https?:\/\/[^/]+/, base)).then((r) => r.text())
    assert.match(m3u, /^#EXTM3U/)
    assert.ok(m3u.includes(`/live/${username}/${password}/${live[0].stream_id}.ts`))
    const xml = await fetch(info.xmltv.replace(/^https?:\/\/[^/]+/, base)).then((r) => r.text())
    assert.ok(xml.includes(`<channel id="${live[0].epg_channel_id}">`))
    const got = await readBytes(`${base}/live/${username}/${password}/${live[0].stream_id}.ts`, 100_000)
    assert.ok(got >= 100_000)
    const bad = await fetch(`${base}/live/${username}/nope/${live[0].stream_id}.ts`)
    assert.equal(bad.status, 401)

    // Each of them can be turned off by itself, and says so then
    const status = (address) => fetch(address.replace(/^https?:\/\/[^/]+/, base)).then((r) => r.status)
    const stream = `${base}/live/${username}/${password}/${live[0].stream_id}.ts`
    const set = (what) =>
      api('PATCH', '/api/admin/settings', { outXtream: true, outPlaylist: true, outGuide: true, ...what })
    await set({ outXtream: false })
    const refused = await x('')
    assert.equal(refused.user_info.auth, 0)
    assert.match(refused.user_info.message, /turned off on this server/)
    assert.deepEqual((await api('GET', '/api/out/info')).on, { xtream: false, playlist: true, guide: true })
    // (what the playlist lists still plays, by the same addresses)
    assert.deepEqual([await status(info.m3u), await status(info.xmltv)], [200, 200])
    assert.ok(await readBytes(stream, 50_000) >= 50_000)
    await set({ outPlaylist: false })
    assert.deepEqual([await status(info.m3u), await status(info.xmltv)], [403, 200])
    assert.equal((await x('')).user_info.auth, 1)
    await set({ outGuide: false })
    assert.deepEqual([await status(info.m3u), await status(info.xmltv)], [200, 403])
    await set({ outXtream: false, outPlaylist: false })
    assert.equal(await status(stream), 403)
    await set({})
    assert.equal((await x('')).user_info.auth, 1)
  }
)

test('HDHomeRun tuner: off by default, then discoverable with a lineup', async () => {
  assert.equal((await fetch(`${base}/hdhr/discover.json`)).status, 404)
  await api('PATCH', '/api/admin/settings', { hdhrEnabled: true })
  const d = await (await fetch(`${base}/hdhr/discover.json`)).json()
  assert.equal(d.TunerCount, 4)
  assert.ok(d.LineupURL.endsWith('/hdhr/lineup.json'))
  const lineup = await (await fetch(`${base}/hdhr/lineup.json`)).json()
  assert.ok(lineup.length >= 4)
  assert.match(lineup[0].URL, /\/hdhr\/auto\/v\d+$/)
  assert.equal(new Set(lineup.map((c) => c.GuideNumber)).size, lineup.length, 'no two channels under one number')
  // Asked only what is there, it says so and opens nothing
  const { tuners } = await api('GET', '/api/now')
  const head = await fetch(lineup[0].URL, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
  assert.deepEqual([head.status, head.headers.get('content-type')], [200, 'video/mp2t'])
  assert.equal((await api('GET', '/api/now')).tuners.length, tuners.length)
  await api('PATCH', '/api/admin/settings', { hdhrEnabled: false })
})

test(
  'a folder of your own shows comes in as a library',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    // a small library of local files
    const media = join(dataDir, 'media')
    for (const [f, secs] of [
      ['TV/Tiny Show/Season 01/Tiny Show - S01E01.mp4', 8],
      ['TV/Tiny Show/Season 01/Tiny Show - S01E02.mp4', 8],
      ['TV/Other Show/Season 01/Other Show - S01E01.mp4', 8],
    ]) {
      mkdirSync(dirname(join(media, f)), { recursive: true })
      const r = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=320x180:r=25',
        '-f',
        'lavfi',
        '-i',
        'sine=r=48000',
        '-t',
        String(secs),
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        join(media, f),
      ])
      assert.equal(r.status, 0)
    }
    const lib = await api('POST', '/api/libraries', {
      name: 'Tiny',
      kind: 'tv',
      paths: [join(media, 'TV')],
      enabled: true,
    })
    await api('POST', `/api/libraries/${lib.id}/scan`)
    await waitFor(async () =>
      ((await api('GET', '/api/libraries')).find((l) => l.id === lib.id)?.counts?.episodes ?? 0) >= 3)
    const series = await api('GET', '/api/vod?kind=series&group=all')
    const mine = (Array.isArray(series) ? series : series.items).filter((x) => /^lib:/.test(x.id)).map((x) => x.name)
    assert.deepEqual(mine.sort(), ['Other Show', 'Tiny Show'])
    // Whoever puts a match right is shown the files it was made from, from the library's folder on
    const show = (Array.isArray(series) ? series : series.items).find((x) => x.name === 'Tiny Show')
    const { files } = await api('GET', `/api/library/files?kind=series&id=${encodeURIComponent(show.id)}`)
    assert.deepEqual(Object.values(files).sort(), [1, 2].map((n) => `Tiny Show/Season 01/Tiny Show - S01E0${n}.mp4`))
    assert.deepEqual((await api('GET', '/api/library/files?kind=movie&id=nothing')).files, {})
  }
)

test(
  'media servers: Plex, Jellyfin and Emby content comes in as your own and plays',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    const media = join(dataDir, 'srvmedia')
    const srt = join(dataDir, 'words.srt')
    writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nSpoken words\n')
    for (const f of [
      'Movies/Server Film (1991)/Server Film (1991).mp4',
      'TV/Server Show (2003)/Season 01/Server Show - S01E01.mp4',
      'TV/Server Show (2003)/Season 01/Server Show - S01E02.mp4',
    ]) {
      mkdirSync(dirname(join(media, f)), { recursive: true })
      assert.equal(
        spawnSync('ffmpeg', [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=s=320x180:r=25',
          '-f',
          'lavfi',
          '-i',
          'sine=r=48000',
          '-i',
          srt,
          // (two sound tracks and the subtitles, each saying its language)
          ...['0:v', '1:a', '1:a', '2:s'].flatMap((m) => ['-map', m]),
          ...[['a:0', 'eng'], ['a:1', 'fre'], ['s:0', 'eng']].flatMap(([s, l]) => ['-metadata:s:' + s, 'language=' + l]),
          '-t',
          '6',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-c:s',
          'mov_text',
          join(media, f),
        ]).status,
        0
      )
    }
    const fake = spawn(
      process.execPath,
      [
        join(root, 'scripts/fake-media-server.mjs'),
        '--dir',
        media,
        '--plex',
        '9941',
        '--jellyfin',
        '9942',
        '--emby',
        '9943',
      ],
      { stdio: 'ignore' }
    )
    try {
      await waitFor(() => fetch('http://127.0.0.1:9942/System/Info/Public').then((r) => r.ok))
      await assert.rejects(
        api('POST', '/api/servers/test', { type: 'plex', url: 'http://127.0.0.1:9941', token: 'wrong' }),
        /401/
      )
      const seen = await api('POST', '/api/servers/test', {
        type: 'plex',
        url: 'http://127.0.0.1:9941',
        token: 'secret-token',
      })
      assert.deepEqual(seen.sections.map((x) => x.kind), ['movies', 'tv'], 'music libraries are left out')
      const made = []
      made.push(await api('POST', '/api/servers', {
        type: 'plex',
        url: 'http://127.0.0.1:9941',
        token: 'secret-token',
      }))
      made.push(await api('POST', '/api/servers', {
        type: 'jellyfin',
        url: '127.0.0.1:9942',
        username: 'demo',
        password: 'pw',
      }))
      made.push(await api('POST', '/api/servers', {
        type: 'emby',
        url: 'http://127.0.0.1:9943',
        token: 'secret-token',
        libraries: ['v-tv'],
      }))
      for (const m of made) {
        assert.equal(m.token, undefined, 'the login stays on the server')
        assert.equal(m.hasToken, true)
      }
      const list = await waitFor(async () => {
        const l = await api('GET', '/api/servers')
        return l.every((x) => x.counts?.episodes === 2) ? l : null
      })
      assert.deepEqual(list.map((x) => [x.type, x.counts.movies, x.counts.series]).sort(), [
        ['emby', 0, 1],
        ['jellyfin', 1, 1],
        ['plex', 1, 1],
      ])
      assert.ok(!JSON.stringify(await api('GET', '/api/sources')).includes('secret-token'))

      for (const m of made) {
        const sid = 'srv:' + m.id
        const group = (await api('GET', '/api/groups?kind=series')).find((g) => g.key.startsWith(sid))
        assert.ok(group, `${m.type} shows have a category`)
      }
      // plays from each kind of server (the original file, through broadcastr)
      const found = await api('GET', '/api/search?q=Server')
      const show = found.series.find((x) => x.name === 'Server Show')
      assert.ok(show.versions.length === 3 && show.versions.every((v) => v.sourceId.startsWith('srv:')))
      assert.match(show.poster, /^\/api\/srvimg\?/)
      assert.equal((await fetch(base + show.poster, { headers: { cookie } })).status, 200)
      for (const v of show.versions) {
        const eps = await api('GET', `/api/series/${encodeURIComponent(v.id)}/episodes`)
        assert.equal(eps.length, 2)
        const plan = await api('POST', '/api/play', {
          kind: 'episode',
          id: eps[0].id,
          caps: { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false },
        })
        assert.ok(!JSON.stringify(plan).includes('secret-token'))
        assert.ok(await readBytes(base + (plan.streamUrl ?? plan.url), 20_000) >= 20_000)
        // (the server itself says nothing about subtitles: the file is looked into)
        assert.equal(plan.subtitles.length, 1, v.sourceId)
        assert.match(await (await fetch(base + plan.subtitles[0].url, { headers: { cookie } })).text(), /Spoken words/)
        // each of them says where the intro is, in its own way
        assert.deepEqual(await api('GET', `/api/vod/episode/${encodeURIComponent(eps[0].id)}/skips`), [
          { kind: 'intro', from: 1, to: 4.5 },
        ])
      }
      // The sound track and the subtitles an episode starts with are the ones the settings ask for
      const first = (await api('GET', `/api/series/${encodeURIComponent(show.versions[0].id)}/episodes`))[0]
      const ask = (more = {}) => api('POST', '/api/play', {
        kind: 'episode',
        id: first.id,
        caps: { video: ['h264'], audio: ['aac'], containers: ['mp4'], hls: false },
        ...more,
      })
      const plain = await ask()
      assert.deepEqual([plain.audioTracks.map((a) => a.lang), plain.audio, plain.subtitle], [['eng', 'fre'], undefined, undefined])
      await api('PATCH', '/api/me/prefs', { audioLang: 'fr', subtitles: 'foreign', subLang: 'en' })
      try {
        const french = await ask()
        assert.deepEqual([french.type, french.audio, french.subtitle], ['stream', 1, 0], 'French sound, read in English')
        assert.match(french.url, /audio=1/)
        assert.ok(await readBytes(base + french.url, 20_000) >= 20_000)
        // (a track somebody chose goes before the settings, and its own language needs no subtitles)
        const chosen = await ask({ audio: 0 })
        assert.deepEqual([chosen.type, chosen.audio, chosen.subtitle], [plain.type, undefined, undefined])
        // (no language chosen for subtitles: they are in the preferred one, which may be the sound's own)
        await api('PATCH', '/api/me/prefs', { subLang: '', lang: 'en' })
        assert.equal((await ask()).subtitle, 0, 'somebody who prefers English reads French sound in English')
        await api('PATCH', '/api/me/prefs', { lang: 'fr' })
        assert.equal((await ask()).subtitle, undefined, 'and French sound needs none for somebody who prefers French')
      } finally {
        await api('PATCH', '/api/me/prefs', { audioLang: '', subtitles: 'off', subLang: '', lang: '' })
      }
      await api('DELETE', `/api/servers/${made[0].id}`)
      assert.equal(
        (await api('GET', '/api/search?q=Server')).series.find((x) => x.name === 'Server Show').versions.length,
        2
      )
    } finally { fake.kill() }
  }
)

test('parental controls: PIN, locks, kids profiles and switching profiles', async () => {
  const admin = cookie
  const users0 = (await api('GET', '/api/status')).users
  const adminUser = users0.find((u) => u.role === 'admin')
  // no PIN yet: nothing can be locked
  const ch = (await api('GET', '/api/channels?group=all'))[0]
  await assert.rejects(api('POST', '/api/parental/lock', { kind: 'channel', id: ch.id, locked: true }), /PIN first/)
  await api('POST', '/api/parental/pin', { pin: '2468' })
  assert.equal((await api('GET', '/api/status')).parentalPin, true)
  await assert.rejects(api('POST', '/api/parental/pin', { pin: '1111', current: '0000' }), /current PIN is wrong/)

  // lock a channel and a movie category
  await api('POST', '/api/parental/lock', { kind: 'channel', id: ch.id, locked: true })
  // (a provider's: the media servers of the test before this one are switched off by now, and say so)
  const provider = (await api('GET', '/api/sources')).find((x) => x.type === 'xtream')
  const movieGroup = (await api('GET', '/api/groups?kind=movie')).find((g) =>
    g.count > 0 && g.key.startsWith(provider.id + ':'))
  await api('POST', '/api/parental/lock', { kind: 'group', id: movieGroup.key, locked: true })
  assert.equal(
    (await api('GET', '/api/channels?group=all')).find((c) => c.id === ch.id).locked,
    true, 'shown with a lock'
  )
  assert.equal((await api('GET', '/api/groups?kind=movie')).find((g) => g.key === movieGroup.key).locked, true)
  const lockedMovie = (await api('GET', `/api/vod?kind=movie&group=${encodeURIComponent(movieGroup.key)}`))[0]
  assert.equal(lockedMovie.locked, true)
  // playing asks for the PIN, at once (423); the movie's own address is refused too
  await assert.rejects(api('POST', '/api/play', { kind: 'live', id: ch.id }), /423.*parental PIN/)
  await assert.rejects(api('POST', '/api/play', { kind: 'movie', id: lockedMovie.id }), /423/)
  // A lock holds for a channel, not for the one version of it that was on the screen
  const both = (await api('GET', '/api/channels?group=all')).find((c) => c.variants?.length > 1)
  assert.ok(both, 'a channel in more than one quality')
  const [shown, other] = both.variants.map((v) => v.id)
  const lockOther = (locked, id) => api('POST', '/api/parental/lock', { kind: 'channel', id, locked, pin: '2468' })
  await lockOther(true, other)
  await assert.rejects(api('POST', '/api/play', { kind: 'live', id: shown }), /423.*parental PIN/)
  assert.equal((await api('GET', '/api/channels?group=all')).find((c) => c.id === both.id).locked, true)
  await lockOther(false, shown)
  assert.ok(!(await api('GET', '/api/channels?group=all')).find((c) => c.id === both.id).locked, 'and off from any')
  await lockOther(true, ch.id)
  assert.equal(
    (await fetch(`${base}/api/vod/movie/${encodeURIComponent(lockedMovie.id)}/file`, { headers: { cookie } })).status,
    423
  )
  // …and so is an episode's, whatever kind its address says it is: any word but "movie" was looked up as an
  // episode, and checked as nothing
  const showGroup = (await api('GET', '/api/groups?kind=series')).find((g) =>
    g.count > 0 && g.key.startsWith(provider.id + ':'))
  await api('POST', '/api/parental/lock', { kind: 'group', id: showGroup.key, locked: true })
  const lockedShow = (await api('GET', `/api/vod?kind=series&group=${encodeURIComponent(showGroup.key)}`))[0]
  const [episode] = await api('GET', `/api/series/${encodeURIComponent(lockedShow.id)}/episodes`)
  const asked = async (kind) =>
    (await fetch(`${base}/api/vod/${kind}/${encodeURIComponent(episode.id)}/file`, { headers: { cookie } })).status
  assert.deepEqual([await asked('episode'), await asked('x'), await asked('series')], [423, 404, 404])
  await api('POST', '/api/parental/lock', { kind: 'group', id: showGroup.key, locked: false, pin: '2468' })
  await assert.rejects(api('POST', '/api/parental/unlock', { pin: '1357' }), /Wrong PIN/)
  await api('POST', '/api/parental/unlock', { pin: '2468' })
  assert.equal((await api('GET', '/api/parental')).unlocked, true)
  const plan = await api('POST', '/api/play', { kind: 'movie', id: lockedMovie.id })
  assert.ok(plan.type)
  // other apps don't get locked things at all
  const x = await api('GET', '/api/out/info')
  const xt = (action) =>
    fetch(`${base}/player_api.php?username=${x.xtream.username}&password=${x.xtream.password}&action=${action}`).then((r) =>
      r.json())
  assert.ok(!(await xt('get_live_streams')).some((c) => c.name === ch.name))
  assert.ok(!(await xt('get_vod_categories')).some((c) => c.category_name.startsWith(movieGroup.name)))
  await api('POST', '/api/parental/relock')
  // taking a lock off needs the PIN
  await assert.rejects(
    api('POST', '/api/parental/lock', { kind: 'channel', id: ch.id, locked: false }),
    /PIN to remove/
  )
  await api('POST', '/api/parental/lock', { kind: 'group', id: movieGroup.key, locked: false, pin: '2468' })

  // a kids profile: ratings limit, search, and no switching out without the PIN
  const kid = await api('POST', '/api/users', {
    name: 'Little one',
    role: 'user',
    kids: true,
    maxRating: 2,
    allowUnrated: false,
  })
  assert.equal(kid.maxRating, 2)
  cookie = ''
  await api('POST', '/api/login', { userId: kid.id })
  const someMovie = (await (await fetch(
    `${base}/api/search?q=${encodeURIComponent(lockedMovie.name.slice(0, 4))}`,
    { headers: { cookie } }
  )).json())
  assert.equal(someMovie.movies.length, 0, 'unrated movies are hidden from search on this kids profile')
  assert.equal((await api('GET', '/api/vod?kind=movie&group=all')).length, 0)
  await assert.rejects(api('POST', '/api/play', { kind: 'movie', id: lockedMovie.id }), /kids profile/)
  // the admin's profile has a password: that still works; a grown-up profile without one needs the PIN
  const relaxed = await (async () => {
    cookie = admin
    const u = await api('POST', '/api/users', { name: 'Grown-up', role: 'user' })
    cookie = ''
    return u
  })()
  await assert.rejects(api('POST', '/api/login', { userId: relaxed.id }), /parental PIN/)
  await assert.rejects(api('POST', '/api/login', { userId: relaxed.id, pin: '0000' }), /Wrong PIN/)
  await api('POST', '/api/login', { userId: relaxed.id, pin: '2468' })
  await api('POST', '/api/login', { userId: adminUser.id, password: 'pw' })
  // removing the PIN removes the locks
  await api('POST', '/api/parental/pin', { pin: null, current: '2468' })
  assert.ok(!(await api('GET', '/api/channels?group=all')).find((c) => c.id === ch.id).locked)
  await api('DELETE', `/api/users/${kid.id}`)
  await api('DELETE', `/api/users/${relaxed.id}`)
})

test('watch history: who watched what, and on which app (admins see everyone)', async () => {
  const now = Date.now()
  await api('POST', '/api/plays', {
    play: {
      id: 'p-admin-1',
      kind: 'movie',
      itemId: 'm1',
      groupId: 'm1',
      title: 'Admin Movie',
      started: now - 60_000,
      updated: now,
      seconds: 45,
    },
    final: true,
  })
  const mine = await api('GET', '/api/plays')
  assert.equal(mine.find((p) => p.id === 'p-admin-1').title, 'Admin Movie')
  await api('POST', '/api/users', { name: 'Viewer2', role: 'user' })
  const admin = cookie
  const v = (await api('GET', '/api/status')).users.find((u) => u.name === 'Viewer2')
  cookie = ''
  await api('POST', '/api/login', { userId: v.id })
  await api('POST', '/api/plays', {
    play: {
      id: 'p-v-1',
      kind: 'live',
      itemId: 'c1',
      groupId: 'c1',
      title: 'News Channel',
      started: now - 50_000,
      updated: now,
      seconds: 40,
    },
    final: true,
  })
  // Someone else's play id can't be taken over
  await api('POST', '/api/plays', {
    play: {
      id: 'p-admin-1',
      kind: 'movie',
      itemId: 'm1',
      groupId: 'm1',
      title: 'Hijack',
      started: now,
      updated: now,
      seconds: 9999,
    },
    final: true,
  })
  await assert.rejects(api('GET', '/api/admin/plays'), /403/)
  cookie = admin
  const all = await api('GET', '/api/admin/plays')
  const vp = all.find((p) => p.id === 'p-v-1')
  assert.equal(vp.userName, 'Viewer2')
  assert.ok(vp.client)
  const ap = all.find((p) => p.id === 'p-admin-1')
  assert.equal(ap.seconds, 45)
  assert.notEqual(ap.userName, 'Viewer2')
})

// ---- MPEG-TS, as much as the test below needs
const PKT = 188
/** The pictures that begin in these packets: their time (ms), whether a player can start there, what is in them */
function pictures (buf) {
  const out = []
  let open = null
  let pid = -1
  for (let i = 0; i + PKT <= buf.length; i += PKT) {
    if (buf[i] !== 0x47) continue
    const id = ((buf[i + 1] & 0x1f) << 8) | buf[i + 2]
    const field = (buf[i + 3] >> 4) & 3
    if (!(field & 1)) continue
    const p = i + 4 + (field & 2 ? 1 + buf[i + 4] : 0)
    const begins = !!(buf[i + 1] & 0x40)
    const video = begins && buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1 && (buf[p + 3] & 0xf0) === 0xe0
    if (video && pid < 0) pid = id
    if (id !== pid) continue
    if (begins) {
      const pts = (buf[p + 9] & 0x0e) * 536870912 + buf[p + 10] * 4194304 + (buf[p + 11] & 0xfe) * 16384
        + buf[p + 12] * 128 + (buf[p + 13] >> 1)
      const key = field === 3 && buf[i + 4] > 0 && !!(buf[i + 5] & 0x40)
      open = { pts: pts / 90, key, bytes: [buf.subarray(p + 9 + buf[p + 8], i + PKT)] }
      out.push(open)
    } else if (open) open.bytes.push(buf.subarray(p, i + PKT))
  }
  return out.map((x) => ({ ...x, bytes: Buffer.concat(x.bytes) }))
}

/**
 * Watching together on an iPhone: the playlist dates every segment by the stream's own clock, counted from
 * 1 January 2001, so the phone can tell which frame it shows. Each date must be the time of the very picture
 * the segment begins with, as the channel's own bytes have it.
 */
async function datedByTheStream (live, getText) {
  const EPOCH = Date.UTC(2001, 0, 1)
  let text = ''
  for (let i = 0; i < 40 && (text.match(/#EXTINF/g) ?? []).length < 3; i++) { await sleep(500); text = await getText(live.url) }
  const lines = text.split('\n')
  const segments = lines.flatMap((l, i) => l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')
    ? [{ at: Date.parse(l.split('TIME:')[1]) - EPOCH, url: lines.slice(i).find((x) => x && !x.startsWith('#')) }]
    : [])
  assert.ok(segments.length >= 3, 'every segment has its date:\n' + text)
  assert.equal(segments.length, (text.match(/#EXTINF/g) ?? []).length)
  // the channel as the server has it, from its beginning
  const from = await fetch(`${base}/api/tuners/${live.tuner}/range?offset=0&length=${16 * 1024 * 1024}`, { headers: { cookie } })
  const source = pictures(Buffer.from(await from.arrayBuffer()))
  assert.ok(source.filter((x) => x.key).length >= 3, 'the channel has keyframes to go by')
  let shift
  for (const seg of segments) {
    const first = pictures(Buffer.from(await (await fetch(base + seg.url)).arrayBuffer()))[0]
    const same = source.find((x) => Math.abs(x.pts - seg.at) < 1)
    assert.ok(same?.key, `a segment dated ${seg.at} begins on the keyframe of that time`)
    // …and it is that very picture: a piece from the middle of it is in the segment's first one
    const piece = same.bytes.subarray(Math.floor(same.bytes.length / 2), Math.floor(same.bytes.length / 2) + 48)
    assert.ok(first.bytes.includes(piece), 'the segment begins with the picture its date names')
    // (what ffmpeg numbers its pictures with is off by the same amount throughout)
    shift ??= first.pts - seg.at
    assert.ok(Math.abs(first.pts - seg.at - shift) < 1)
  }
}

test('iPhone (no MSE): live TV and converted movies come as HLS', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const caps = { video: ['h264'], audio: ['aac', 'mp3'], containers: ['mp4'], mse: false, ts: false, hls: true }
  const getText = async (u) => {
    const r = await fetch(base + u, { headers: { cookie } })
    assert.equal(r.status, 200, `${u}: ${r.status} ${r.status !== 200 ? await r.text() : ''}`)
    return r.text()
  }
  const segmentOk = async (playlist) => {
    assert.ok((playlist.match(/#EXTINF/g) ?? []).length >= 1)
    const seg = playlist.split('\n').find((l) => l && !l.startsWith('#'))
    const r = await fetch(base + seg)
    assert.equal(r.status, 200)
    assert.ok((await r.arrayBuffer()).byteLength > 1000)
  }
  const ch = (await api('GET', '/api/channels?group=all')).find((c) => /News/.test(c.name))
  const live = await api('POST', '/api/play', { kind: 'live', id: ch.id, caps, lane: 'test-iphone' })
  assert.equal(live.type, 'hls')
  assert.equal(live.live, true)
  await segmentOk(await getText(live.url))
  await datedByTheStream(live, getText)
  // An episode from the library folder (no provider connection needed), repackaged for the iPhone
  const series = await api('GET', '/api/vod?kind=series&group=all')
  const show = (Array.isArray(series) ? series : series.items).find((x) => /^lib:/.test(x.id))
  const eps = await api('GET', `/api/series/${encodeURIComponent(show.id)}/episodes`)
  const ep = (Array.isArray(eps) ? eps : eps.episodes)[0]
  const plan = await api('POST', '/api/play', { kind: 'episode', id: ep.id, caps, force: 'remux', lane: 'test-iphone' })
  assert.equal(plan.type, 'stream')
  assert.equal(plan.hls, true)
  const pl = await getText(plan.url + '&t=2&lane=test-iphone')
  assert.match(pl, /#EXT-X-PLAYLIST-TYPE:EVENT/)
  // From the beginning, not from the newest segment; and a picture that isn't HDR needs no declaring
  assert.match(pl, /#EXT-X-START:TIME-OFFSET=0/)
  assert.doesNotMatch(pl, /#EXT-X-STREAM-INF/)
  await segmentOk(pl)
})

test(
  'iPhone: stopping frees the channel straight away (no lingering viewer holding the provider)',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    const caps = { video: ['h264'], audio: ['aac'], containers: ['mp4'], mse: false, ts: false, hls: true }
    // A channel that's already open (joining it needs no provider connection)
    const ch = (await api('GET', '/api/channels?group=all')).find((c) => /News 24 HD/.test(c.name))
    const viewers = async () =>
      ((await api('GET', '/api/now')).tuners ?? []).filter((t) => t.channelId === ch.id).reduce(
        (n, t) => n + (t.viewers ?? 0),
        0
      )
    const before = await viewers()
    const plan = await api('POST', '/api/play', { kind: 'live', id: ch.id, caps, lane: 'test-stop' })
    assert.equal((await fetch(base + plan.url, { headers: { cookie } })).status, 200)
    assert.equal(await viewers(), before + 1)
    assert.equal((await api('POST', '/api/hls/stop', { lane: 'test-stop' })).ended, 1)
    assert.equal(await viewers(), before)
  }
)

test('fixing a TMDB match for a show from your own folders', async () => {
  const { createServer } = await import('node:http')
  // A tiny stand-in for TMDB: two shows to choose from
  const shows = {
    101: { id: 101, name: 'Wrong Show', first_air_date: '1990-01-01', overview: 'Not this one.' },
    202: {
      id: 202,
      name: 'Right Show',
      first_air_date: '2004-05-06',
      overview: 'This one.',
      poster_path: '/right.jpg',
    },
  }
  const tmdb = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    res.setHeader('content-type', 'application/json')
    if (u.pathname === '/3/search/tv') return res.end(JSON.stringify({ results: Object.values(shows) }))
    const m = /^\/3\/tv\/(\d+)$/.exec(u.pathname)
    if (m && shows[m[1]]) return res.end(JSON.stringify(shows[m[1]]))
    res.statusCode = 404; res.end('{}')
  })
  await new Promise((r) => tmdb.listen(0, '127.0.0.1', r))
  try {
    await api('PATCH', '/api/admin/settings', {
      tmdbEnabled: true,
      tmdbKey: 'test',
      tmdbApi: `http://127.0.0.1:${tmdb.address().port}`,
    })
    const series = await api('GET', '/api/vod?kind=series&group=all')
    const own = (Array.isArray(series) ? series : series.items).find((x) => /^lib:/.test(x.sourceId))
    const hits = await api('GET', `/api/meta/search?kind=series&q=${encodeURIComponent('Show')}`)
    assert.deepEqual(hits.map((h) => h.tmdbId), [101, 202])
    let art = await api('POST', '/api/meta/match', { kind: 'series', id: own.id, tmdbId: 202 })
    assert.equal(art.tmdbId, 202)
    assert.equal(art.title, 'Right Show')
    assert.equal(art.manual, 202)
    // The list shows the match too: its proper title, year and poster
    const listed = async () => {
      const l = await api('GET', '/api/vod?kind=series&group=all')
      return (Array.isArray(l) ? l : l.items).find((x) => x.id === own.id)
    }
    let row = await listed()
    assert.equal(row.name, 'Right Show')
    assert.equal(row.year, '2004')
    assert.match(row.poster ?? '', /right\.jpg$/)
    // Change your mind: another match replaces everything from the old one
    art = await api('POST', '/api/meta/match', { kind: 'series', id: own.id, tmdbId: 101 })
    assert.equal(art.title, 'Wrong Show')
    // No match at all
    art = await api('POST', '/api/meta/match', { kind: 'series', id: own.id, tmdbId: null })
    assert.equal(art.manual, 'none')
    assert.equal(art.tmdbId, undefined)
    row = await listed()
    assert.notEqual(row.name, 'Wrong Show', 'no match: back to its own name')
    // A provider's title too: shown as what was chosen, with the provider's own name kept beside it, until told otherwise
    const other = (Array.isArray(series) ? series : series.items).find((x) => !/^(lib|srv):/.test(x.sourceId))
    const theirs = async () => {
      const x = (await api('GET', '/api/search?q=' + encodeURIComponent(other.name))).series.find((s) => s.id === other.id)
      return [x.name, x.title]
    }
    await api('POST', '/api/meta/match', { kind: 'series', id: other.id, tmdbId: 202 })
    assert.deepEqual(await theirs(), [other.name, 'Right Show'])
    await api('POST', '/api/meta/match', { kind: 'series', id: other.id, tmdbId: null })
    assert.deepEqual(await theirs(), [other.name, undefined])
    // (asked for names, a page is answered also when nothing is known of what was typed)
    assert.deepEqual((await api('GET', '/api/search/better?q=qqqqzzzz')).series, [])
  } finally {
    await api('PATCH', '/api/admin/settings', { tmdbEnabled: false, tmdbKey: '', tmdbApi: '' })
    // (the genres may still be being asked for)
    tmdb.close()
    tmdb.closeAllConnections()
  }
})

test(
  'resuming a film whose sound is converted: picture and sound start together',
  { skip: !hasFfmpeg && 'needs ffmpeg' },
  async () => {
    // A keyframe every 2 s, B-frames, Dolby sound: the picture is copied and only the sound converted
    const media = join(dataDir, 'syncmedia')
    mkdirSync(media, { recursive: true })
    assert.equal(
      spawnSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=320x180:r=24',
        '-f',
        'lavfi',
        '-i',
        'sine=r=48000',
        '-t',
        '12',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-g',
        '48',
        '-keyint_min',
        '48',
        '-sc_threshold',
        '0',
        '-bf',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'ac3',
        join(media, 'Sync Film (2001).mkv'),
      ]).status,
      0
    )
    const lib = await api('POST', '/api/libraries', { name: 'Sync', kind: 'movies', paths: [media], enabled: true })
    await api('POST', `/api/libraries/${lib.id}/scan`)
    await waitFor(async () =>
      ((await api('GET', '/api/libraries')).find((l) => l.id === lib.id)?.counts?.movies ?? 0) >= 1)
    const movies = await api('GET', '/api/vod?kind=movie&group=all')
    const mv = (Array.isArray(movies) ? movies : movies.items).find((m) => /Sync Film/.test(m.name))
    const plan = await api('POST', '/api/play', {
      kind: 'movie',
      id: mv.id,
      caps: { video: ['h264'], audio: ['aac', 'mp3'], containers: ['mp4'], hls: false },
    })
    assert.equal(plan.type, 'stream')
    assert.equal(plan.mode, 'remux')
    // Asked for 7 s: copied video can only begin on the keyframe before, and the player is told so
    const where = await api('GET', plan.url.replace(/\/stream\?.*$/, '') + '/seekpoint?t=7&mode=remux')
    assert.ok(Math.abs(where.t - 6) < 0.02, `keyframe before 7 s is at 6 s (got ${where.t})`)
    const firstTimes = async (t) => {
      const r = await fetch(base + plan.url + `&t=${t}&lane=sync`, { headers: { cookie } })
      assert.equal(r.status, 200)
      const file = join(dataDir, `sync-${t}.mp4`)
      writeFileSync(file, Buffer.from(await r.arrayBuffer()))
      const times = (sel, what) =>
        spawnSync('ffprobe', [
          '-v',
          'error',
          '-select_streams',
          sel,
          '-show_entries',
          'packet=' + what,
          '-of',
          'csv=p=0',
          file,
        ]).stdout
          .toString()
          .trim()
          .split('\n')
          .map(Number)
      return {
        video: times('v:0', 'dts_time'),
        audio: times('a:0', 'pts_time'),
        offset: Number(r.headers.get('x-stream-offset')),
      }
    }
    for (const t of [where.t, 7, 0]) {
      const got = await firstTimes(t)
      assert.equal(got.offset, t === 0 ? 0 : where.t, 'starts on the keyframe')
      // Both begin at the very start of the stream, and the sound has no hole after its first packet
      // (a late start or a hole is what made browsers play the sound early)
      assert.ok(got.video[0] < 0.05, `picture starts at ${got.video[0]}`)
      assert.ok(got.audio[0] < 0.05, `sound starts at ${got.audio[0]}`)
      assert.ok(got.audio[1] - got.audio[0] < 0.1, `sound continues from its start (${got.audio[0]} → ${got.audio[1]})`)
      // …and there is as much picture as sound: neither was cut short at the front
      const span = (a) => a[a.length - 1] - a[0]
      assert.ok(
        Math.abs(span(got.video) - span(got.audio)) < 0.3,
        `picture ${span(got.video).toFixed(2)} s, sound ${span(got.audio).toFixed(2)} s`
      )
    }
  }
)

test('a profile without admin rights cannot change sources', async () => {
  await api('POST', '/api/users', { name: 'Kid', role: 'user', password: 'kid' })
  const admin = cookie
  const users = (await api('GET', '/api/status')).users
  const kid = users.find((u) => u.name === 'Kid')
  cookie = ''
  await api('POST', '/api/login', { userId: kid.id, password: 'kid' })
  await assert.rejects(api('POST', '/api/sources', { name: 'x', type: 'm3u', url: 'http://x' }), /403/)
  // Nor take off what somebody else has booked, also not with the button that books it
  const kids = cookie
  cookie = admin
  const [ch] = await api('GET', '/api/channels?group=all')
  const start = Date.now() + 30 * 3600_000
  const it = { kind: 'record', channelId: ch.id, start, stop: start + 3600_000, title: 'Booked By Admin' }
  await api('POST', '/api/schedules/toggle', it)
  cookie = kids
  await assert.rejects(api('POST', '/api/schedules/toggle', it), /403.*Only the person/)
  cookie = admin
  assert.equal((await api('POST', '/api/schedules/toggle', it)).on, false)
})

test('guide search and series rules look for every word of a title', async () => {
  // "the" alone matches plenty: the other words have to narrow it, in any order
  const search = (q) => api('GET', '/api/search/programmes?q=' + encodeURIComponent(q))
  const hits = await waitFor(async () => { const h = await search('show the test'); return h.length && h })
  assert.ok(hits.every((h) => h.p.title === 'The Test Show'))
  assert.equal((await search('the nosuchword')).length, 0)
  const upcoming = await api('POST', '/api/rules/preview', { title: 'The Test Show' })
  assert.ok(upcoming.length > 0, 'a rule finds its airings')
  assert.ok(upcoming.every((p) => p.title === 'The Test Show'))
})

test("an M3U playlist's addresses carry the login: they stay on the server, and its channels still tune", async () => {
  const url = `http://127.0.0.1:${PROVIDER}/get.php?username=demo&password=demo&type=m3u_plus`
  const src = await api('POST', '/api/sources', { name: 'List', type: 'm3u', enabled: true, url, refresh: true })
  const mine = await waitFor(async () => {
    const c = (await api('GET', '/api/channels')).filter((x) => x.sourceId === src.id)
    return c.length && c
  })
  const one = await api('GET', `/api/channels/${encodeURIComponent(mine[0].id)}`)
  const sent = JSON.stringify([await api('GET', '/api/channels'), one, await api('GET', '/api/search?q=News')])
  assert.ok(!sent.includes('/demo/demo/'), 'no provider address with the login in what clients are sent')
  assert.equal(one.url, undefined)
  // The server itself still knows where the channel is
  const plan = await api('POST', '/api/play', { kind: 'live', id: one.id })
  assert.equal(plan.type, 'tuner')
  await api('DELETE', `/api/tuners/${plan.tuner.id}/viewers/${plan.viewer}`)
  await api('DELETE', `/api/sources/${src.id}`)
})

test('more than one provider: each has an "All" of its own, listed under its name', async () => {
  const url = `http://127.0.0.1:${PROVIDER}/get.php?username=demo&password=demo&type=m3u_plus`
  const src = await api('POST', '/api/sources', { name: 'Second', type: 'm3u', enabled: true, url, refresh: true })
  const key = 'all:' + src.id
  const groups = await waitFor(async () => {
    const g = await api('GET', '/api/groups?kind=live')
    return g.some((x) => x.key === key) && g
  })
  const at = groups.findIndex((g) => g.key === key)
  assert.equal(groups[at].name, 'All from Second')
  assert.deepEqual(
    { name: groups[at - 1].name, heading: groups[at - 1].heading },
    { name: 'Second', heading: true },
    'it comes first under its provider'
  )
  assert.ok(groups.some((g) => g.name === 'All from Fake'), 'the other provider has one too')
  assert.ok(groups.some((g) => g.key === 'all'), 'and everything together is still there')
  // It lists that provider's channels and nobody else's, as many as it says
  const list = await api('GET', `/api/channels?group=${encodeURIComponent(key)}`)
  assert.ok(list.length > 0)
  assert.ok(list.every((c) => c.sourceId === src.id))
  const own = groups.filter((g) => g.key.startsWith(src.id + ':')).reduce((n, g) => n + g.count, 0)
  assert.equal(groups[at].count, own)
  // A made-up key for a source that isn't there lists nothing
  assert.deepEqual(await api('GET', '/api/channels?group=all:nobody'), [])
  await api('DELETE', `/api/sources/${src.id}`)
  await waitFor(async () => !(await api('GET', '/api/groups?kind=live')).some((g) => g.key === key))
  // One provider beside a library: its groups are under its name as well, which needn't be on each of
  // them then, and they begin with its "All"
  const one = await api('GET', '/api/groups?kind=live')
  const head = one.findIndex((g) => g.heading && g.name === 'Fake')
  assert.deepEqual(one.filter((g) => g.heading).map((g) => g.name), ['Custom groups', 'Fake'])
  assert.deepEqual([one[head + 1].key.startsWith('all:'), one[head + 1].name], [true, 'All from Fake'])
  assert.equal(one[head + 1].count, one.find((g) => g.key === 'all').count)
})

test('Settings → Channels: the version that plays first, hidden with its versions, a guide by hand', async () => {
  const listed = async () => await api('GET', '/api/channels?group=all')
  const manage = (how) => api('GET', '/api/manage/channels?' + how)
  const row = (await manage('show=all&limit=500')).rows.find((c) => c.versions?.length > 1)
  assert.ok(row, 'a channel with more than one version')
  assert.equal(row.id, row.ids[0])
  // The version chosen plays first: it is the row, wherever the channel is listed
  const other = row.versions[1].id
  await api('POST', '/api/manage/channels', { ids: row.ids, first: other })
  assert.equal((await listed()).find((c) => c.variants?.some((v) => v.id === other)).id, other)
  // …and the player offers all of them for any one of them, that one first
  const offered = (await api('GET', `/api/channels/${encodeURIComponent(row.id)}/streams`)).map((v) => v.id)
  assert.deepEqual([offered[0], offered.slice().sort()], [other, row.ids.slice().sort()])
  let now = await manage('show=version')
  assert.deepEqual([now.counts.version, now.rows[0].first, now.rows[0].id], [1, other, other])
  await api('POST', '/api/manage/channels', { ids: row.ids, first: null })
  assert.equal((await listed()).find((c) => c.variants?.some((v) => v.id === other)).id, row.id)
  // Hidden with all its versions: none of them takes its place
  await api('POST', '/api/manage/channels', { ids: row.ids, hidden: true })
  assert.ok(!(await listed()).some((c) => row.ids.includes(c.id)), 'gone from the lists')
  now = await manage('show=hidden&q=' + encodeURIComponent(row.name.toLowerCase()))
  assert.deepEqual([now.counts.hidden, now.rows.map((c) => c.hidden)], [1, [true]])
  await api('POST', '/api/manage/channels', { ids: row.ids, hidden: false })
  assert.ok((await listed()).some((c) => c.id === row.id), 'and back')
  // A guide chosen by hand is listed as that, also when it is to have none
  await api('POST', '/api/guide/match', { ids: row.ids, epgKey: '' })
  now = await manage('show=guide')
  assert.deepEqual([now.counts.guide, now.rows[0].guideBy, now.rows[0].guide], [1, 'none', undefined])
  await api('POST', '/api/guide/match', { ids: row.ids, epgKey: null })
  now = await manage('show=guide')
  assert.deepEqual([now.counts.guide, now.counts.hidden, now.counts.version], [0, 0, 0])
  assert.deepEqual(await api('GET', '/api/chanprefs'), [], 'nothing is left of what was chosen')
})

test('Settings → Channels: what was searched for has the channels with a guide first, whatever their number', async () => {
  const manage = (q) => api('GET', '/api/manage/channels?show=all&limit=500&q=' + encodeURIComponent(q))
  // Two of one group, both found by the group's name; the one the provider lists first is to have no guide
  const [first, second] = (await manage('entertainment')).rows
  assert.ok(first.guide && second.guide && first.group === second.group)
  await api('POST', '/api/guide/match', { ids: first.ids, epgKey: '' })
  try {
    assert.deepEqual((await manage('entertainment')).rows.map((c) => c.id), [second.id, first.id])
    // (one that is called what was typed comes before those only in a group called it, guide or not)
    const named = first.name.split(' ')[0]
    assert.equal((await manage(named)).rows[0].id, first.id)
    // Nothing is searched for: the provider's order, as it was
    const all = (await manage('')).rows.map((c) => c.id)
    assert.ok(all.indexOf(first.id) < all.indexOf(second.id))
  } finally {
    await api('POST', '/api/guide/match', { ids: first.ids, epgKey: null })
  }
})

test('channels merged by hand are one: in every list, for the archive, for a lock, until taken apart', async () => {
  const manage = (how) => api('GET', '/api/manage/channels?' + how)
  const listed = (group) => api('GET', '/api/channels?group=' + encodeURIComponent(group))
  const all = (await manage('show=all&limit=500')).rows
  // One with two versions and an archive, and one from another category with neither
  const a = all.find((c) => c.versions?.length > 1)
  const b = all.find((c) => !c.versions && c.group !== a.group)
  assert.ok(a && b && !(await api('GET', '/api/channels/' + encodeURIComponent(b.id))).archiveDays)
  const ids = [...a.ids, ...b.ids].sort()
  await assert.rejects(api('POST', '/api/manage/join', { ids: a.ids }), /two or more channels/)
  await api('POST', '/api/manage/join', { ids })
  // Wherever one of them is listed, the row has every version, and the other isn't listed by itself
  const groups = await api('GET', '/api/groups?kind=live')
  const keyOf = (name) => groups.find((g) => g.name === name && !g.heading).key
  for (const group of ['all', keyOf(a.group), keyOf(b.group)]) {
    const rows = (await listed(group)).filter((c) => ids.includes(c.id))
    assert.deepEqual(rows.map((c) => c.variants.map((v) => v.id).sort()), [ids], group)
  }
  for (const id of [a.id, b.id]) {
    const offered = await api('GET', `/api/channels/${encodeURIComponent(id)}/streams`)
    assert.deepEqual(offered.map((v) => v.id).sort(), ids, 'the player offers what was merged by hand')
    assert.ok(!/https?:.*\/live\//.test(JSON.stringify(offered)), 'without saying where they come from')
  }
  let now = await manage('show=joined')
  assert.deepEqual([now.hand, now.rows[0].joined, now.rows[0].ids.slice().sort()], [1, true, ids])
  assert.equal(new Set(now.rows[0].versions.map((v) => v.part)).size, 2, 'made of two channels')
  assert.deepEqual((await api('GET', '/api/manage/channel?id=' + encodeURIComponent(b.id))).ids.slice().sort(), ids)
  // The archive of one is offered for the other, and a lock on one holds for all of them
  assert.ok((await api('GET', '/api/channels/' + encodeURIComponent(b.id))).archiveDays > 0)
  const lock = (locked) => api('POST', '/api/parental/lock', { kind: 'channel', id: b.id, locked, pin: '2468' })
  await api('POST', '/api/parental/pin', { pin: '2468' })
  await lock(true)
  try {
    assert.equal((await listed('all')).find((c) => ids.includes(c.id)).locked, true)
    await assert.rejects(api('POST', '/api/play', { kind: 'live', id: a.id }), /423.*parental PIN/)
    // …and nothing is saved from its archive without the PIN
    const stop = Date.now() - 3600_000
    await assert.rejects(
      api('POST', '/api/schedules/toggle', { kind: 'record', channelId: a.id, start: stop - 3600_000, stop, title: 'x' }),
      /423.*parental PIN/
    )
  } finally {
    await lock(false)
    await api('POST', '/api/parental/pin', { pin: null, current: '2468' })
  }
  // Taken out, it is a channel of its own again, and nothing is left of the join
  await api('POST', '/api/manage/apart', { ids: b.ids })
  now = await manage('show=all&limit=500')
  assert.equal(now.hand, 0)
  assert.deepEqual(now.rows.find((c) => c.id === a.id).ids, a.ids)
  // (what is one by its names is listed with the merged ones too, so that it can be seen and taken apart)
  assert.ok((await manage('show=joined')).rows.some((c) => c.id === a.id && c.versions.length > 1 && !c.joined))
  assert.ok(now.rows.find((c) => c.id === b.id && !c.versions))
  assert.ok(!(await api('GET', '/api/channels/' + encodeURIComponent(b.id))).archiveDays)
  // All of them at once, as the settings page does
  await api('POST', '/api/manage/join', { ids })
  await api('POST', '/api/chanprefs/reset', { what: 'joined' })
  assert.equal((await manage('show=joined')).hand, 0)
  // One version of a channel that is one by its names, taken out: a channel of its own, listed with the merged
  // ones so that it can be found again, and put back by merging it with the rest
  const [out, ...rest] = a.ids
  await api('POST', '/api/manage/alone', { id: out })
  now = await manage('show=joined')
  assert.deepEqual([now.hand, now.rows[0].id, now.rows[0].alone, now.rows[0].versions], [1, out, true, undefined])
  const rows = (await listed('all')).filter((c) => a.ids.includes(c.id))
  assert.deepEqual(rows.map((c) => (c.variants ?? [c]).map((v) => v.id).sort()).sort(), [[out], rest.slice().sort()].sort())
  await api('POST', '/api/manage/join', { ids: a.ids })
  now = await manage('show=all&limit=500')
  assert.deepEqual([now.hand, now.rows.find((c) => c.ids.includes(out)).ids.slice().sort()], [0, a.ids.slice().sort()])
})

test('"hide adult content" also keeps those titles out of the lists that span categories', async () => {
  const adult = (list) => list.filter((m) => /adult/i.test(m.group))
  assert.equal(adult(await api('GET', '/api/vod?kind=movie&group=all')).length, 1, 'there is one to hide')
  await api('PATCH', '/api/me/prefs', { hideAdult: true })
  try {
    assert.ok(
      !(await api('GET', '/api/groups?kind=movie')).some((g) => /adult/i.test(g.name)),
      'its category is not listed'
    )
    assert.equal(adult(await api('GET', '/api/vod?kind=movie&group=all')).length, 0, 'and "All" leaves its titles out')
  } finally {
    await api('PATCH', '/api/me/prefs', { hideAdult: false })
  }
})

test('a whole list is tagged: a page that has it is told so, and gets it again once it is another', async () => {
  const ask = (path, tag) => fetch(base + path, { headers: { cookie, ...(tag ? { 'if-none-match': tag } : {}) } })
  for (const path of ['/api/channels?group=all&sort=provider', '/api/vod?kind=movie&group=all&sort=provider']) {
    const first = await ask(path)
    const tag = first.headers.get('etag')
    assert.equal(first.status, 200)
    assert.ok(tag, 'the list has a tag')
    assert.match(first.headers.get('cache-control'), /no-cache/)
    const list = await first.json()
    assert.ok(list.length > 3)
    // the same list again: nothing is sent, and whoever has no copy gets all of it
    const again = await ask(path, tag)
    assert.equal(again.status, 304)
    assert.equal((await again.arrayBuffer()).byteLength, 0)
    assert.deepEqual(await (await ask(path)).json(), list)
    assert.equal((await ask(path, '"something-else"')).status, 200)
  }
  // a change to what is in it: another tag, and the list as it is now
  const path = '/api/channels?group=all&sort=provider'
  const before = await ask(path)
  const tag = before.headers.get('etag')
  const list = await before.json()
  // (how the lists are made is the server's: a profile can't choose otherwise for itself)
  await api('PATCH', '/api/me/prefs', { combineVariants: false })
  assert.equal((await ask(path, tag)).status, 304)
  await api('PATCH', '/api/admin/settings', { combineVariants: false })
  try {
    const after = await ask(path, tag)
    assert.equal(after.status, 200)
    assert.notEqual(after.headers.get('etag'), tag)
    assert.ok((await after.json()).length > list.length, 'every stream is a row of its own now')
  } finally {
    await api('PATCH', '/api/admin/settings', { combineVariants: true })
  }
  assert.equal((await ask(path, tag)).status, 304)
  // a profile's own lists are made each time, untagged
  assert.equal((await ask('/api/channels?group=fav')).headers.get('etag'), null)
})

test('a list of titles has each copy by its id alone, and plots only when asked for', async () => {
  const all = await api('GET', '/api/vod?kind=movie&group=all&sort=provider')
  const copies = all.find((m) => m.versions)
  if (copies) {
    assert.ok(copies.versions.length > 1)
    for (const v of copies.versions) assert.deepEqual(Object.keys(v), ['id'])
    assert.equal(copies.versions[0].id, copies.id)
    // (its page asks for them in full)
    const full = await api('GET', `/api/versions?kind=movie&id=${encodeURIComponent(copies.id)}`)
    assert.equal(full.length, copies.versions.length)
    assert.ok(full.every((v) => v.name))
  }
  for (const kind of ['movie', 'series']) {
    const plain = await api('GET', `/api/vod?kind=${kind}&group=all&sort=provider`)
    const told = await api('GET', `/api/vod?kind=${kind}&group=all&sort=provider&plots=1`)
    assert.equal(plain.length, told.length)
    assert.ok(plain.every((x) => x.plot === undefined))
    const one = await api('GET', `/api/${kind === 'movie' ? 'movies' : 'series'}/${encodeURIComponent(plain[0].id)}`)
    assert.equal(told[0].plot, one.plot)
  }
})

test('groups of your own: made, filled, listed under a heading of theirs, renamed, backed up, removed', async () => {
  const groups = (kind) => api('GET', '/api/groups?kind=' + kind)
  // Their heading is there, and nothing in the list but groups (they are made in Settings → IPTV Manager)
  let live = await groups('live')
  let at = live.findIndex((g) => g.key === 'h:my')
  assert.equal(live[at].name, 'Custom groups')
  assert.ok(!live.some((g) => g.key === 'my:manage'))
  const channels = await api('GET', '/api/channels?group=all')
  const [a, b] = [channels[2], channels[0]]
  const { id } = await api('POST', '/api/mygroups', { kind: 'live', name: '  Late   night ', items: [a.id] })
  await api('POST', `/api/mygroups/${id}/items`, { ids: [b.id, 'gone'] })
  live = await groups('live')
  at = live.findIndex((g) => g.key === 'h:my')
  assert.deepEqual(
    [live[at + 1].key, live[at + 1].name, live[at + 1].count],
    ['my:' + id, 'Late night', 2],
    'what is no longer there is not counted'
  )
  // It lists what was put in it, in that order, and says which groups a channel is in
  const listed = async () => (await api('GET', '/api/channels?group=my:' + id)).map((c) => c.id)
  assert.deepEqual(await listed(), [a.id, b.id])
  assert.deepEqual((await api('GET', `/api/mygroups/${id}`)).items.map((x) => x.name), [a.name, b.name])
  assert.deepEqual((await api('GET', '/api/mygroups?kind=live&item=' + encodeURIComponent(b.id))).map((g) => g.has), [true])
  assert.deepEqual(await api('GET', '/api/mygroups?kind=movie'), [], 'a group is of one kind')
  // Other apps have it too: a category before the provider's, with its channels, and in the playlist a group
  const { xtream } = await api('GET', '/api/out/info')
  const asked = (action) => fetch(
    `${base}/player_api.php?username=${xtream.username}&password=${xtream.password}&action=${action}`
  ).then((r) => r.json())
  const cats = await asked('get_live_categories')
  assert.equal(cats[0].category_name, 'Late night')
  assert.ok(cats.length > 1 && !cats.some((c) => /IPTV Manager|Custom groups/.test(c.category_name)))
  const inIt = await asked('get_live_streams&category_id=' + cats[0].category_id)
  assert.deepEqual(inIt.map((c) => [c.name, c.category_id]), [a, b].map((c) => [c.name, cats[0].category_id]))
  const everything = await asked('get_live_streams')
  const sameA = everything.find((c) => c.name === a.name)
  assert.notEqual(sameA.category_id, cats[0].category_id, 'by itself a channel is in its provider’s category')
  assert.ok(sameA.category_ids.includes(Number(cats[0].category_id)))
  const playlist = await (await fetch(
    `${base}/get.php?username=${xtream.username}&password=${xtream.password}&type=m3u_plus&output=ts`
  )).text()
  assert.deepEqual(
    playlist.split('\n').filter((l) => l.includes('group-title="Late night"')).map((l) => l.split(',').pop()),
    [a.name, b.name]
  )
  await api('PATCH', `/api/mygroups/${id}`, { name: 'Night' })
  await api('POST', `/api/mygroups/${id}/items`, { ids: [a.id], on: false })
  assert.deepEqual(await listed(), [b.id])
  await assert.rejects(api('PATCH', `/api/mygroups/${id}`, { name: ' ' }), /Give the group a name/)
  await assert.rejects(api('GET', '/api/mygroups/nobodys'), /404/)
  // Movies have groups of their own. None of it is a profile's: its backup file has its Favourites, not the lineup
  const movie = (await api('GET', '/api/vod?kind=movie&group=all'))[0]
  const films = await api('POST', '/api/mygroups', { kind: 'movie', name: 'To watch', items: [movie.id] })
  assert.deepEqual((await api('GET', '/api/vod?kind=movie&group=my:' + films.id)).map((m) => m.id), [movie.id])
  const backup = await api('GET', '/api/backup')
  assert.equal(backup.user.groups, undefined)
  assert.equal(backup.user.chanPrefs, undefined)
  assert.ok(Array.isArray(backup.user.favorites))
  await api('DELETE', `/api/mygroups/${id}`)
  await api('DELETE', `/api/mygroups/${films.id}`)
  assert.deepEqual(await api('GET', '/api/channels?group=my:' + id), [])
  assert.ok(!(await groups('live')).some((g) => g.key === 'my:' + id))
})

test('search: the best answer first, and a typo put right when nothing is called that', async () => {
  const find = (q) => api('GET', '/api/search?q=' + encodeURIComponent(q))
  const exact = await find('big test movie')
  assert.match(exact.movies[0].name, /^Big Test Movie/)
  assert.equal(exact.meant, undefined)
  // (punctuation and an accent are nothing)
  assert.match((await find('Bíg-Test: movie')).movies[0].name, /^Big Test Movie/)
  const typo = await find('big tset moive')
  assert.equal(typo.meant, 'big test movie')
  assert.match(typo.movies[0].name, /^Big Test Movie/)
  // What is near nothing is nothing
  const none = await find('qqqqzzzz')
  assert.deepEqual([none.movies.length, none.series.length, none.channels.length, none.meant], [0, 0, 0, undefined])
})

test('Home: the channels a profile usually has on at about this time, and its own rows', async () => {
  const usual = async () => (await api('GET', '/api/channels?group=usual')).map((c) => c.id)
  const before = await usual()
  const all = await api('GET', '/api/channels?group=all')
  const ch = all.find((c) => !before.includes(c.id))
  // Half an hour of it at this time yesterday is a habit; five minutes of another is none
  const yesterday = Date.now() - 86400_000
  const watched = (id, channel, seconds) => api('POST', '/api/plays', {
    final: true,
    play: {
      id, kind: 'live', itemId: channel.id, groupId: channel.id, title: channel.name,
      started: yesterday, updated: yesterday + seconds * 1000, seconds,
    },
  })
  const other = all.find((c) => c.id !== ch.id && !before.includes(c.id))
  await watched('usual-1', ch, 1800)
  await watched('usual-2', other, 300)
  const now = await usual()
  assert.ok(now.includes(ch.id))
  assert.ok(!now.includes(other.id))
  // (no group of the list: it is Home's)
  assert.ok(!(await api('GET', '/api/groups?kind=live')).some((g) => g.key === 'usual'))
  // Its own rows of titles are from what it watched to some length: without that, or without TMDB, there are none
  assert.deepEqual(await api('GET', '/api/home/for-you'), [])
})

test('Recommended: what TMDB says is popular and new, of the titles there are', async () => {
  const { createServer } = await import('node:http')
  const lists = {
    '/3/trending/movie/week': [
      { id: 9001, title: 'Late Night Test', release_date: '2020-03-01' },
      { id: 9002, title: 'Nobody Has This', release_date: '2024-01-01' },
    ],
    '/3/movie/now_playing': [{ id: 9003, title: 'Big Test Movie', release_date: '2021-06-01' }],
    '/3/movie/popular': [{ id: 9001, title: 'Late Night Test', release_date: '2020-03-01' }],
    '/3/movie/top_rated': [{ id: 9004, title: 'Server Film' }],
    // (a genre: asked for by its number)
    '/3/discover/movie?28': [
      { id: 9003, title: 'Big Test Movie', release_date: '2021-06-01' },
      { id: 9004, title: 'Server Film' },
      { id: 9005, title: 'Sync Film' },
      { id: 9001, title: 'Late Night Test', release_date: '2020-03-01' },
    ],
    '/3/discover/movie?35': [{ id: 9002, title: 'Nobody Has This' }],
    // (a streaming service: asked for by its number, for the country the server is in)
    '/3/discover/movie?on8': [
      { id: 9005, title: 'Sync Film' }, { id: 9004, title: 'Server Film' },
      { id: 9003, title: 'Big Test Movie', release_date: '2021-06-01' },
      { id: 9001, title: 'Late Night Test', release_date: '2020-03-01' },
    ],
  }
  const tmdb = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    res.setHeader('content-type', 'application/json')
    const one = /^\/3\/movie\/(900\d)$/.exec(u.pathname)
    if (one) {
      const it = Object.values(lists).flat().find((x) => x.id === Number(one[1]))
      res.end(JSON.stringify({ ...it, genres: [{ id: 35, name: 'Comedy' }] }))
      return
    }
    const genre = u.searchParams.get('with_genres')
    const on = u.searchParams.get('with_watch_providers')
    if (on) assert.match(u.searchParams.get('watch_region') ?? '', /^[A-Z]{2}$/)
    const list = lists[u.pathname + (genre ? '?' + genre : on ? '?on' + on : '')] ?? []
    res.end(JSON.stringify({ results: u.searchParams.get('page') === '1' ? list : [] }))
  })
  await new Promise((r) => tmdb.listen(0, '127.0.0.1', r))
  const has = async () => (await api('GET', '/api/vod?kind=movie&group=picks')).length > 0
  try {
    assert.equal(await has(), false, 'not without TMDB')
    await api('PATCH', '/api/admin/settings', {
      tmdbEnabled: true,
      tmdbKey: 'for-the-lists',
      tmdbApi: `http://127.0.0.1:${tmdb.address().port}`,
    })
    // (asked for behind the list's back: it is there the next time)
    await waitFor(has)
    // In TMDB's order, a title once whatever its copies, and without what nobody here has
    const rows = await api('GET', '/api/vod?kind=movie&group=picks')
    assert.deepEqual(rows.map((m) => m.name.replace(/ FHD$/, '')), ['Late Night Test (2020)', 'Big Test Movie (2021)'])
    assert.equal(rows[1].versions.length, 2, 'both copies of a title, as one')
    // Discover: a row for each list there is something of, a title in the first of TMDB's lists that has it,
    // and a genre only with enough of it here to be worth a row
    const named = (m) => m.name.replace(/ \(\d+\).*$/, '')
    const discover = async () => api('GET', '/api/vod/discover?kind=movie')
    await waitFor(async () => (await discover()).some((r) => r.key === 'picks:genre:28'))
    const found = await discover()
    const row = (key) => found.find((r) => r.key === key)?.items.map(named)
    assert.deepEqual(row('picks:trending'), ['Late Night Test'])
    assert.deepEqual(row('picks:fresh'), ['Big Test Movie'])
    assert.equal(row('picks:popular'), undefined, 'all of it was in a row before')
    assert.deepEqual(row('picks:top'), ['Server Film'])
    assert.deepEqual(row('picks:genre:28'), ['Big Test Movie', 'Server Film', 'Sync Film', 'Late Night Test'])
    assert.equal(row('picks:genre:35'), undefined, 'a comedy that nobody has is no row')
    assert.deepEqual(row('picks:on:8'), ['Sync Film', 'Server Film', 'Big Test Movie', 'Late Night Test'])
    assert.equal(found.find((r) => r.key === 'picks:on:8').name, 'Popular on Netflix')
    // Your own folders have a row each, by their name
    const own = found.filter((r) => !/^(picks:|recent$|fav$)/.test(r.key))
    assert.ok(own.some((r) => r.items.some((m) => /^(Server|Sync) Film$/.test(named(m)))), JSON.stringify(own))
    assert.equal(found[0].items[0].plot, undefined, 'as a list has them')
    // … and the whole of a row is a list like any other; the category list has none of them, nor what is recommended
    assert.ok(!(await api('GET', '/api/groups?kind=movie')).some((g) => g.key.startsWith('picks')))
    assert.equal((await api('GET', '/api/vod?kind=movie&group=picks:genre:28')).length, 4)
    // What else is of a genre stays in its place: a title whose page was opened is stored again, and went to the end
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(dataDir, 'server', 'broadcastr.db'))
    const store = (m) => db.prepare('INSERT OR REPLACE INTO art (id, data) VALUES (?, ?)')
      .run(m.id, JSON.stringify({ id: m.id, genres: [35] }))
    const mine = (await api('GET', '/api/vod?kind=movie&group=all')).find((m) => m.id.startsWith('lib:'))
    const comedies = async () => {
      // (a match, so that the server reads them again)
      await api('POST', '/api/meta/match', { kind: 'movie', id: mine.id, tmdbId: 9001 })
      await new Promise((r) => setTimeout(r, 3000))
      return (await api('GET', '/api/vod?kind=movie&group=picks:genre:35')).map(named)
    }
    for (const m of rows) store(m)
    const order = await comedies()
    assert.ok(order.length >= 2, order.join())
    const first = rows.find((m) => named(m) === order[0]) ?? rows[0]
    store(first)
    assert.deepEqual(await comedies(), order)
    db.close()
    await api('POST', '/api/meta/match', { kind: 'movie', id: mine.id, auto: true })
    // A profile can do without the rows in Movies and Series; the list is still there for Home, which has a
    // switch of its own
    await api('PATCH', '/api/me/prefs', { showPicks: false })
    assert.equal((await api('GET', '/api/vod?kind=movie&group=picks')).length, 2)
    await api('PATCH', '/api/me/prefs', { showPicks: true })
  } finally {
    await api('PATCH', '/api/admin/settings', { tmdbEnabled: false, tmdbKey: '', tmdbApi: '' })
    // (the genres may still be being asked for)
    tmdb.close()
    tmdb.closeAllConnections()
  }
  assert.equal(await has(), false)
})

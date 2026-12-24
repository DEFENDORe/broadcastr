#!/usr/bin/env node
// A fake IPTV provider for development and tests: Xtream Codes API, M3U, XMLTV, live channels
// (real-time ffmpeg test streams with AAC, Dolby AC-3 and MP2 audio, plus a live HLS channel),
// movies and series files, catch-up, and a connection limit that answers HTTP 458 like real ones.
//
//   node scripts/fake-provider.mjs [--port 9900] [--max 1] [--dir /tmp/fake-iptv]
//                                  [--linger 400]   how long a closed connection still counts (ms)
//                                  [--refuse 458]   the HTTP status an extra connection gets (some providers say 403)
//                                  [--movies 300]   this many more movies (made-up titles; some TMDB "doesn't know")
//                                  [--tmdb-delay 60] the stand-in TMDB answers after this many ms, like the real one
//                                  [--tmdb-limit 40] ...and answers 429 past this many requests a second
//                                  [--adult]        one more movie, in a category named as adult content
//                                  [--subs]         one more movie, with English and French subtitles in it
//                                  [--logos]        channels get logos: dark, white, coloured, black-and-white, boxed
// [--archive-rate 200] catch-up is sent at this many kB a second (else as fast as it goes)
// [--archive-sd] News 24 SD keeps an archive as News 24 HD does, of one day
// [--burst 12]      a channel begins with this many seconds at once, as many providers send it
// [--keyframes 10]  seconds between the keyframes of a channel (else 2)
// [--extra 400]     this many more channels
// [--groups 40]     ...in this many groups of their own (else in those of the others)
//                                  [--logins 3]     this many logins, each allowed --max connections:
//                                                   demo/demo, then demo2/pass2, demo3/pass3…
//
// Xtream login: server http://127.0.0.1:9900  user: demo  pass: demo
// M3U:          http://127.0.0.1:9900/get.php?username=demo&password=demo&type=m3u_plus

import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, statSync, createReadStream, readdirSync, readFileSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
const PORT = Number(opt('--port', 9900))
const MAX = Number(opt('--max', 1))
const LINGER = Number(opt('--linger', 400))
const REFUSE = Number(opt('--refuse', 458))
const DIR = opt('--dir', '/tmp/fake-iptv')
const BURST = opt('--burst') ? ['-readrate_initial_burst', opt('--burst')] : []
const KEYFRAMES = Number(opt('--keyframes', 2))
const USER = 'demo', PASS = 'demo'
/** Every login the provider accepts, with its password (a provider that sells a login per stream has several) */
const LOGINS = new Map([[USER, PASS]])
for (let i = 2; i <= Number(opt('--logins', 1)); i++) LOGINS.set('demo' + i, 'pass' + i)
const BASE = `http://127.0.0.1:${PORT}`
mkdirSync(DIR, { recursive: true })

const CHANNELS = [
  { id: 101, name: 'News 24 HD', cat: 1, epg: 'news24.us', color: 'blue', audio: 'aac', archive: 3 },
  // (--archive-sd: it keeps a day of archive too, so the channel has two streams to play catch-up from)
  { id: 102, name: 'News 24 SD', cat: 1, epg: 'news24.us', color: 'blue', audio: 'aac', archive: process.argv.includes('--archive-sd') ? 1 : undefined },
  { id: 103, name: 'Movie Max (Dolby)', cat: 2, epg: 'moviemax.us', color: 'purple', audio: 'ac3' },
  { id: 104, name: 'Euro Sport MP2', cat: 3, epg: 'eurosport.uk', color: 'green', audio: 'mp2' },
  { id: 105, name: 'Kids Zone', cat: 2, epg: 'kidszone.us', color: 'orange', audio: 'aac' },
  { id: 106, name: 'HLS Live', cat: 3, epg: 'hlslive.us', color: 'teal', audio: 'aac', hls: true },
]
// --extra N: N more channels (sharing the guide data above), for testing a big lineup
const GROUPS = Number(opt('--groups', 0))
for (let i = 0, n = Number(opt('--extra', 0)), base = CHANNELS.slice(0, 5); i < n; i++) {
  const b = base[i % base.length]
  CHANNELS.push({
    ...b,
    id: 2000 + i,
    cat: GROUPS ? 100 + i % GROUPS : b.cat,
    name: `${b.name.replace(/ (HD|SD|\(Dolby\)|MP2)$/, '')} ${i + 1}`,
    archive: undefined,
  })
}
// --logos: a logo for every channel, in the kinds real providers send. Dark and white ones are
// the test: each vanishes into one of the app's themes unless the app does something about it.
const LOGO_KINDS = ['dark', 'white', 'colour', 'both', 'boxed']
const LOGOS = args.includes('--logos')
const logoOf = (c) => LOGOS ? `${BASE}/logo/${LOGO_KINDS[c.id % LOGO_KINDS.length]}.svg?n=${c.id}` : ''
function logoSvg (kind) {
  const ink = {
    dark: ['#10151c', '#1d2530'],
    white: ['#ffffff', '#f1f4f8'],
    colour: ['#e4572e', '#2e86de'],
    both: ['#0c0c0c', '#ffffff'],
    boxed: ['#ffffff', '#ffd24d'],
  }[kind]
    ?? ['#888', '#888']
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100" width="160" height="100">` +
    (kind === 'boxed' ? '<rect width="160" height="100" fill="#7a1fa2"/>' : '') +
    `<circle cx="34" cy="50" r="24" fill="${ink[1]}"/><text x="66" y="64" font-family="Arial, sans-serif" font-weight="800" font-size="40" fill="${ink[0]}">TV${kind === 'both' ? '' : '+'}</text></svg>`
}
const CATS = [
  { category_id: '1', category_name: 'US| NEWS' },
  { category_id: '2', category_name: 'US| ENTERTAINMENT' },
  { category_id: '3', category_name: 'UK| SPORTS' },
  ...Array.from({ length: GROUPS }, (_, i) => ({ category_id: String(100 + i), category_name: `US| REGION ${i + 1}` })),
]

// ---- media files generated once
function make (file, args) {
  const p = join(DIR, file)
  if (existsSync(p)) return p
  console.log('generating', file)
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args, p], { stdio: 'inherit' })
  if (r.status) throw new Error('ffmpeg failed for ' + file)
  return p
}
const src = (secs, color, freq = 440) => [
  '-f',
  'lavfi',
  '-i',
  `testsrc2=size=640x360:rate=25:duration=${secs}`,
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=${freq}:duration=${secs}`,
  '-vf',
  `drawbox=c=${color}@0.5:t=fill:w=120:h=60`,
]
const MOVIES = [
  {
    id: 201,
    name: 'Big Test Movie (2021)',
    file: make('movie-h264-aac.mp4', [
      ...src(90, 'red'),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '50',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
    ]),
    ext: 'mp4',
  },
  {
    id: 202,
    name: '|EN| Dolby Movie (2019) 4K',
    file: make('movie-h264-ac3.mkv', [
      ...src(90, 'yellow', 330),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '50',
      '-c:a',
      'ac3',
      '-ac',
      '6',
    ]),
    ext: 'mkv',
  },
  { id: 203, name: 'Big Test Movie (2021) FHD', file: join(DIR, 'movie-h264-aac.mp4'), ext: 'mp4' },
  {
    id: 204,
    name: 'HEVC Movie (2022)',
    file: make('movie-hevc-aac.mkv', [
      ...src(60, 'cyan', 550),
      '-c:v',
      'libx265',
      '-preset',
      'ultrafast',
      '-x265-params',
      'log-level=error',
      '-c:a',
      'aac',
    ]),
    ext: 'mkv',
  },
]
// --subs: one more movie, with subtitles in it (a line every five seconds, in English and in French)
if (args.includes('--subs')) {
  const lines = (word) => Array.from({ length: 12 }, (_, i) =>
    `${i + 1}\n00:00:${String(i * 5 + 1).padStart(2, '0')},000 --> 00:00:${String(i * 5 + 4).padStart(2, '0')},000\n${word} ${i + 1}\n`).join('\n')
  mkdirSync(DIR, { recursive: true })
  writeFileSync(join(DIR, 'en.srt'), lines('Line'))
  writeFileSync(join(DIR, 'fr.srt'), lines('Ligne'))
  MOVIES.push({
    id: 297,
    name: 'Subtitled Film (2020)',
    ext: 'mkv',
    file: make('movie-subs.mkv', [
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=60',
      '-f', 'lavfi', '-i', 'sine=frequency=500:duration=60',
      '-i', join(DIR, 'en.srt'), '-i', join(DIR, 'fr.srt'),
      '-map', '0:v', '-map', '1:a', '-map', '2:s', '-map', '3:s',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt',
      '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=fre',
    ]),
  })
}
// A title in a category a provider would mark as adult, for "hide adult content"
const ADULT = args.includes('--adult')
if (ADULT) MOVIES.push({ id: 299, name: 'Late Night Test (2020)', file: MOVIES[0].file, ext: 'mp4', cat: '11' })
// --movies N: N more movies sharing one file, to see how a big list behaves (posters, TMDB lookups).
// Every seventh is one the stand-in TMDB has never heard of ("nothing" in its name).
const WORDS = [
  'Silent', 'Golden', 'Midnight', 'Broken', 'Electric', 'Hidden', 'Final', 'Crimson', 'Distant', 'Paper',
  'River', 'Harbour', 'Garden', 'Signal', 'Empire', 'Winter', 'Mirror', 'Engine', 'Lantern', 'Orchard',
]
for (let i = 0, n = Number(opt('--movies', 0)); i < n; i++) {
  const name = `${WORDS[i % 20]} ${WORDS[(i * 7 + 3) % 20]} ${i % 7 === 6 ? 'Nothing ' : ''}${i + 1}`
  MOVIES.push({ id: 5000 + i, name: `${name} (${1980 + (i % 45)})`, file: join(DIR, 'movie-h264-aac.mp4'), ext: 'mp4' })
}
const EPISODES = [1, 2, 3].map((n) => ({
  id: 300 + n,
  season: 1,
  episode: n,
  title: `Pilot part ${n}`,
  file: make(`ep${n}.mp4`, [
    ...src(45, 'green', 200 + n * 100),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '50',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
  ]),
}))
/** /stats/air: one more episode than before, and the show has changed */
let aired = 0, showChanged = Math.floor(Date.now() / 1000)
const episodesNow = () => [
  ...EPISODES,
  ...Array.from({ length: aired }, (_, i) => ({
    ...EPISODES[i % 3],
    id: 304 + i,
    episode: 4 + i,
    title: `Later part ${4 + i}`,
  })),
]
const ARCHIVE = make('archive.ts', [
  ...src(120, 'pink', 600),
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-g',
  '50',
  '-c:a',
  'ac3',
  '-f',
  'mpegts',
])

// ---- live HLS channel (one ffmpeg writing segments)
const hlsDir = join(DIR, 'hls')
mkdirSync(hlsDir, { recursive: true })
const hls = spawn(
  'ffmpeg',
  [
    '-hide_banner',
    '-loglevel',
    'error',
    '-re',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=25',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880',
    '-vf',
    'drawbox=c=teal@0.5:t=fill:w=120:h=60',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '50',
    '-c:a',
    'aac',
    '-f',
    'hls',
    '-hls_time',
    '2',
    '-hls_list_size',
    '6',
    '-hls_flags',
    'delete_segments',
    join(hlsDir, 'index.m3u8'),
  ],
  { stdio: 'ignore' }
)
process.on('exit', () => hls.kill())
// Being stopped skips 'exit' unless it is asked for, which left these ffmpegs running for good
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0))

// ---- connection accounting (like real providers: closed connections count for a moment)
// Each login is counted by itself. `open` is the connections of all of them together.
let open = 0
const openBy = Object.fromEntries([...LOGINS.keys()].map((u) => [u, 0]))
const stats = {
  connections: 0,
  refused: 0,
  perChannel: {},
  perLogin: {},
  archive: [],
  seriesInfo: 0,
  tmdb: 0,
  tmdbPeakPerSecond: 0,
  tmdbPeakAtOnce: 0,
  tmdbRefused: 0,
  tmdbByKind: {},
}
function take (user) {
  if (MAX && openBy[user] >= MAX) { stats.refused++; return false }
  open++; openBy[user]++; stats.connections++
  stats.perLogin[user] = (stats.perLogin[user] || 0) + 1
  return true
}
const release = (user) =>
  setTimeout(() => { open = Math.max(0, open - 1); openBy[user] = Math.max(0, openBy[user] - 1) }, LINGER)
/** The login in a stream address (/live/user/pass/…), if the provider knows it */
function loginOf (path) {
  const [, , user, pass] = path.split('/').map((x) => decodeURIComponent(x))
  return LOGINS.get(user) === pass ? user : null
}

function liveStream (res, ch, user) {
  if (!take(user)) {
    res.writeHead(REFUSE, { 'content-type': 'text/plain' })
    res.end('Max connections reached')
    return
  }
  stats.perChannel[ch.id] = (stats.perChannel[ch.id] || 0) + 1
  const acodec = ch.audio === 'ac3' ? ['-c:a', 'ac3', '-ac', '6']
    : ch.audio === 'mp2' ? ['-c:a', 'mp2']
    : ['-c:a', 'aac']
  const p = spawn('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-re',
    ...BURST,
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=25',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${300 + ch.id}`,
    '-vf',
    `drawbox=c=${ch.color}@0.5:t=fill:w=120:h=60,drawtext=text='${ch.name.replace(/[':()]/g, '')} %{localtime}':x=10:y=300:fontsize=20:fontcolor=white`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-g',
    String(25 * KEYFRAMES),
    ...acodec,
    '-f',
    'mpegts',
    'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'ignore'] })
  res.writeHead(200, { 'content-type': 'video/mp2t' })
  p.stdout.pipe(res)
  const done = () => { p.kill('SIGKILL'); release(user) }
  res.on('close', done)
}

/** `rate`: kB a second (0: as fast as it goes) */
function sendFile (req, res, file, type, user, rate = 0) {
  if (!take(user)) {
    res.writeHead(REFUSE)
    res.end()
    return
  }
  const size = statSync(file).size
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
  let start = 0, end = size - 1
  if (m) {
    start = m[1] ? Number(m[1]) : size - Number(m[2])
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  }
  if (start >= size || start > end) {
    release(user)
    res.writeHead(416, { 'content-range': `bytes */${size}` })
    return res.end()
  }
  res.writeHead(m ? 206 : 200, {
    'content-type': type,
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  })
  const rs = createReadStream(file, { start, end, ...(rate ? { highWaterMark: Math.round(rate * 100) } : {}) })
  if (rate) {
    rs.on('data', (d) => {
      rs.pause()
      res.write(d)
      setTimeout(() => rs.resume(), 100)
    }).on('end', () => res.end())
  } else rs.pipe(res)
  res.on('close', () => { rs.destroy(); release(user) })
}

function xmltv () {
  const pad = (n) => String(n).padStart(2, '0')
  const fmt = (t) => {
    const d = new Date(t)
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00 +0000`
  }
  const start = Math.floor(Date.now() / 1800_000) * 1800_000 - 6 * 3600_000
  let x = '<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="fake">\n'
  const seen = new Set()
  for (const c of CHANNELS) {
    if (seen.has(c.epg)) continue
    seen.add(c.epg)
    x += `<channel id="${c.epg}"><display-name>${c.name.replace(/ (HD|SD)$/, '')}</display-name></channel>\n`
  }
  seen.clear()
  for (const c of CHANNELS) {
    if (seen.has(c.epg)) continue
    seen.add(c.epg)
    for (let i = 0; i < 48 * 2; i++) {
      const s = start + i * 1800_000
      const sports = c.cat === 3
      const title = sports ? (i % 2 ? 'Toronto Maple Leafs vs Boston Bruins' : 'Sports Desk')
        : c.epg.startsWith('news') ? 'Evening News'
        : (i % 3 === 0 ? 'The Test Show' : `Programme ${i}`)
      x += `<programme start="${fmt(s)}" stop="${fmt(s + 1800_000)}" channel="${c.epg}"><title>${title}</title><desc>Description of ${title} number ${i}.</desc>${title === 'The Test Show' ? `<episode-num system="xmltv_ns">0.${i}.</episode-num>${i % 6 === 0 ? '<new />' : '<previously-shown />'}` : ''}<category>${sports ? 'Sports' : c.cat === 1 ? 'News' : 'Series'}</category></programme>\n`
    }
  }
  return x + '</tv>\n'
}

function m3u () {
  let s = `#EXTM3U url-tvg="${BASE}/xmltv.php?username=${USER}&password=${PASS}"\n`
  for (const c of CHANNELS) {
    s += `#EXTINF:-1 tvg-id="${c.epg}" tvg-name="${c.name}"${LOGOS ? ` tvg-logo="${logoOf(c)}"` : ''} group-title="${CATS.find((x) => x.category_id === String(c.cat)).category_name}"${c.archive ? ` catchup="xc" catchup-days="${c.archive}"` : ''},${c.name}\n${c.hls ? `${BASE}/hls/index.m3u8` : `${BASE}/live/${USER}/${PASS}/${c.id}.ts`}\n`
  }
  for (const m of MOVIES) {
    s += `#EXTINF:-1 group-title="Movies",${m.name}\n${BASE}/movie/${USER}/${PASS}/${m.id}.${m.ext}\n`
  }
  for (const e of EPISODES) {
    s += `#EXTINF:-1 group-title="Series",Test Series S0${e.season}E0${e.episode} ${e.title}\n${BASE}/series/${USER}/${PASS}/${e.id}.mp4\n`
  }
  return s
}

const json = (res, v) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }

http.createServer((req, res) => {
  const url = new URL(req.url, BASE)
  const q = url.searchParams
  const p = url.pathname
  if (p === '/stats') return json(res, { open, openBy, ...stats })
  if (p === '/stats/air') {
    aired++
    showChanged++
    return json(res, { episodes: episodesNow().length })
  }
  // Start the TMDB counters again (between two measurements)
  if (p === '/stats/reset-tmdb') {
    Object.assign(stats, { tmdb: 0, tmdbPeakPerSecond: 0, tmdbPeakAtOnce: 0, tmdbRefused: 0, tmdbByKind: {} })
    tmdbTimes = []
    return json(res, { ok: true })
  }
  // A tiny stand-in for TMDB (set Settings → Posters → API address to http://127.0.0.1:<port>/tmdb)
  if (p.startsWith('/tmdb/')) return fakeTmdb(p.slice(5), q, res)
  if (p === '/player_api.php') {
    const who = q.get('username')
    if (!LOGINS.has(who) || LOGINS.get(who) !== q.get('password')) {
      return json(res, { user_info: { auth: 0, message: 'Invalid login' } })
    }
    const a = q.get('action')
    if (!a) {
      return json(res, {
        user_info: {
          auth: 1,
          status: 'Active',
          exp_date: String(Math.floor(Date.now() / 1000) + 86400 * 30),
          max_connections: String(MAX),
          active_cons: String(openBy[who]),
          is_trial: '0',
          allowed_output_formats: ['m3u8', 'ts'],
        },
        server_info: { timezone: 'UTC' },
      })
    }
    if (a === 'get_live_categories') return json(res, CATS)
    if (a === 'get_vod_categories') {
      return json(res, [
        { category_id: '10', category_name: 'EN| MOVIES' },
        ...(ADULT ? [{ category_id: '11', category_name: 'XXX| ADULT' }] : []),
      ])
    }
    if (a === 'get_series_categories') return json(res, [{ category_id: '20', category_name: 'EN| SERIES' }])
    if (a === 'get_live_streams') {
      return json(
        res,
        CHANNELS.filter((c) => !c.hls).map((c, i) => ({
          num: i + 1,
          name: c.name,
          stream_id: c.id,
          stream_icon: logoOf(c),
          epg_channel_id: c.epg,
          category_id: String(c.cat),
          tv_archive: c.archive ? 1 : 0,
          tv_archive_duration: c.archive ?? 0,
        }))
      )
    }
    if (a === 'get_vod_streams') {
      return json(
        res,
        MOVIES.map((m) => ({
          name: m.name,
          stream_id: m.id,
          stream_icon: '',
          rating: '7.5',
          added: String(Math.floor(Date.now() / 1000) - m.id),
          category_id: m.cat ?? '10',
          container_extension: m.ext,
        }))
      )
    }
    if (a === 'get_series') {
      return json(res, [
        {
          name: 'Test Series',
          series_id: 900,
          cover: '',
          plot: 'A show made of test patterns.',
          category_id: '20',
          releaseDate: '2020-01-01',
          last_modified: String(showChanged),
        },
      ])
    }
    if (a === 'get_series_info') stats.seriesInfo++
    if (a === 'get_series_info') {
      return json(res, {
        info: { name: 'Test Series', plot: 'A show made of test patterns.' },
        episodes: {
          1: episodesNow().map((e) => ({
            id: String(e.id),
            episode_num: e.episode,
            title: e.title,
            container_extension: 'mp4',
            season: 1,
            info: { duration_secs: 45, plot: 'Episode ' + e.episode },
          })),
        },
      })
    }
    if (a === 'get_vod_info') {
      return json(res, {
        info: { plot: 'A movie about test patterns.', genre: 'Testing', director: 'ffmpeg', youtube_trailer: '' },
        movie_data: {},
      })
    }
    return json(res, [])
  }
  if (p.startsWith('/logo/')) {
    res.writeHead(200, { 'content-type': 'image/svg+xml' })
    return res.end(logoSvg(p.slice(6).replace(/\.svg$/, '')))
  }
  if (p === '/xmltv.php') { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(xmltv()) }
  if (p === '/get.php') { res.writeHead(200, { 'content-type': 'audio/x-mpegurl' }); return res.end(m3u()) }
  // Streams are asked for with a login in the address: one the provider doesn't know gets nothing
  const user = /^\/(live|movie|series|timeshift)\//.test(p) ? loginOf(p) : USER
  if (!user) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('Invalid login') }
  let m = /^\/live\/[^/]+\/[^/]+\/(\d+)\.(ts|m3u8)$/.exec(p)
  if (m) {
    const ch = CHANNELS.find((c) => c.id === Number(m[1]))
    if (!ch) { res.writeHead(404); return res.end() }
    return liveStream(res, ch, user)
  }
  m = /^\/movie\/[^/]+\/[^/]+\/(\d+)\.\w+$/.exec(p)
  if (m) {
    const mv = MOVIES.find((x) => x.id === Number(m[1]))
    if (!mv) { res.writeHead(404); return res.end() }
    return sendFile(req, res, mv.file, mv.ext === 'mkv' ? 'video/x-matroska' : 'video/mp4', user)
  }
  m = /^\/series\/[^/]+\/[^/]+\/(\d+)\.\w+$/.exec(p)
  if (m) {
    const e = episodesNow().find((x) => x.id === Number(m[1]))
    if (!e) { res.writeHead(404); return res.end() }
    return sendFile(req, res, e.file, 'video/mp4', user)
  }
  if (p.startsWith('/timeshift/')) {
    // Like real ones: "3 days" is an hour less, and a programme that began before that isn't there at all
    const [, , , , , begin = '', file = ''] = p.split('/')
    const days = CHANNELS.find((c) => c.id === parseInt(file, 10))?.archive ?? 0
    const began = Date.parse(begin.replace(/:(\d\d)-(\d\d)$/, 'T$1:$2:00Z'))
    if (Date.now() - began > (days * 24 - 1) * 3600_000) { res.writeHead(404); return res.end() }
    stats.archive.push({ path: p.split('/').slice(4).join('/'), range: req.headers.range })
    return sendFile(req, res, ARCHIVE, 'video/mp2t', user, Number(opt('--archive-rate', 0)))
  }
  if (p.startsWith('/hls/')) {
    const f = join(hlsDir, p.slice(5))
    if (!existsSync(f)) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'content-type': f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' })
    return res.end(readFileSync(f))
  }
  res.writeHead(404); res.end('not found')
}).listen(PORT, '127.0.0.1', () =>
  console.log(`fake provider on ${BASE} (max ${MAX} connection${MAX === 1 ? '' : 's'})`))

void readdirSync

// ---------------------------------------------------------------- fake TMDB
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)
// How hard the stand-in TMDB is being asked: the most requests in any one second, and at once
const TMDB_DELAY = Number(opt('--tmdb-delay', 0))
const TMDB_LIMIT = Number(opt('--tmdb-limit', 0))
let tmdbTimes = []
let tmdbOpen = 0
function fakeTmdb (path, q, res) {
  if (path.startsWith('/t/p/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
  const now = Date.now()
  tmdbTimes = tmdbTimes.filter((t) => now - t < 1000)
  if (TMDB_LIMIT && tmdbTimes.length >= TMDB_LIMIT) {
    stats.tmdbRefused++
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
    return res.end('{"status_code":25,"status_message":"Your request count is over the allowed limit."}')
  }
  tmdbTimes.push(now)
  stats.tmdb++
  stats.tmdbPeakPerSecond = Math.max(stats.tmdbPeakPerSecond, tmdbTimes.length)
  stats.tmdbPeakAtOnce = Math.max(stats.tmdbPeakAtOnce, ++tmdbOpen)
  const kind = path.startsWith('/3/search/') ? 'search'
    : /\/season\//.test(path) ? 'season'
    : path.startsWith('/3/person/') ? 'person'
    : 'details'
  stats.tmdbByKind[kind] = (stats.tmdbByKind[kind] || 0) + 1
  res.on('close', () => { tmdbOpen-- })
  if (TMDB_DELAY) return setTimeout(() => tmdbAnswer(path, q, res), TMDB_DELAY)
  return tmdbAnswer(path, q, res)
}
function tmdbAnswer (path, q, res) {
  const title = (q.get('query') || '').trim()
  const idOf = (t) => 1000 + [...t.toLowerCase()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 90000, 7)
  let m
  if ((m = /^\/3\/search\/(movie|tv)$/.exec(path))) {
    if (!title || /nothing/i.test(title)) return json(res, { results: [] })
    const tv = m[1] === 'tv'
    return json(res, {
      results: [
        {
          id: idOf(title),
          [tv ? 'name' : 'title']: title,
          overview: `Plot of ${title} from TMDB.`,
          poster_path: `/poster-${idOf(title)}.jpg`,
          backdrop_path: `/backdrop-${idOf(title)}.jpg`,
          vote_average: 7.4,
          [tv ? 'first_air_date' : 'release_date']: '2020-05-01',
        },
      ],
    })
  }
  if ((m = /^\/3\/tv\/(\d+)\/season\/(\d+)$/.exec(path))) {
    return json(res, {
      episodes: Array.from({ length: 12 }, (_, i) => ({
        episode_number: i + 1,
        name: `Real Episode Name ${m[2]}x${i + 1}`,
        overview: `What happens in episode ${i + 1}.`,
        still_path: `/still-${m[1]}-${m[2]}-${i + 1}.jpg`,
        air_date: '2020-06-01',
        vote_average: 8,
      })),
    })
  }
  if ((m = /^\/3\/(movie|tv)\/(\d+)$/.exec(path))) {
    const tv = m[1] === 'tv'
    return json(res, {
      id: Number(m[2]),
      [tv ? 'name' : 'title']: 'Title ' + m[2],
      overview: 'Details overview.',
      genres: [{ id: 1, name: 'Drama' }],
      poster_path: `/poster-${m[2]}.jpg`,
      backdrop_path: `/backdrop-${m[2]}.jpg`,
      vote_average: 7.4,
      credits: { cast: [], crew: [] },
      aggregate_credits: { cast: [], crew: [] },
      videos: { results: [] },
      reviews: { results: [] },
      recommendations: { results: [] },
      images: { backdrops: [{ file_path: `/bd2-${m[2]}.jpg` }], logos: [] },
      external_ids: {},
      number_of_seasons: 1,
      seasons: [{ season_number: 1 }],
    })
  }
  res.writeHead(404); res.end('{}')
}

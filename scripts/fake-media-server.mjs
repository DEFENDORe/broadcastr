// Stand-ins for a Plex, a Jellyfin and an Emby server (and plex.tv's sign-in), for tests.
// They answer the handful of calls broadcastr makes, are strict about how the login is sent,
// and serve real video files from a folder laid out as:
//   <dir>/Movies/<Title (Year)>/<file>      <dir>/TV/<Show (Year)>/Season 01/<Show - S01E02.ext>
//
//   node scripts/fake-media-server.mjs --dir /tmp/media --plex 9801 --jellyfin 9802 --emby 9803 --plextv 9804

import http from 'node:http'
import { readdirSync, statSync, createReadStream, existsSync } from 'node:fs'
import { join, extname, basename } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d }
const dir = arg('dir', '/tmp/media')
const TOKEN = arg('token', 'secret-token')
const USER = { name: 'demo', password: 'pw', id: 'user-1' }
const VIDEO = new Set(['.mp4', '.mkv', '.avi', '.mov', '.ts'])

const walk = (d) =>
  (existsSync(d)
    ? readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      (e.isDirectory() ? walk(join(d, e.name)) : VIDEO.has(extname(e.name).toLowerCase()) ? [join(d, e.name)] : []))
    : [])
const title = (s) => ({
  name: s.replace(/\s*\((\d{4})\)\s*$/, ''),
  year: Number(/\((\d{4})\)\s*$/.exec(s)?.[1]) || undefined,
})

/** A number for each film, show and episode that stays its own, as a real server's do, whatever comes or goes */
const ids = new Map()
const idOf = (key) => ids.get(key) ?? ids.set(key, String(100 + ids.size)).get(key)

function catalog () {
  const movies = walk(join(dir, 'Movies')).map((file) => ({
    id: idOf(file),
    file,
    ...title(basename(join(file, '..'))),
  }))
  const shows = new Map()
  const episodes = []
  for (const file of walk(join(dir, 'TV'))) {
    const rel = file.slice(join(dir, 'TV').length + 1).split(/[\\/]/)
    const key = rel[0]
    if (!shows.has(key)) shows.set(key, { id: idOf('show ' + key), ...title(key) })
    const m = /S(\d+)E(\d+)/i.exec(basename(file))
    episodes.push({
      id: idOf(file),
      file,
      show: shows.get(key).id,
      season: Number(m?.[1] ?? 1),
      episode: Number(m?.[2] ?? 1),
      name: `Episode ${Number(m?.[2] ?? 1)}`,
    })
  }
  return { movies, shows: [...shows.values()], episodes }
}

function sendFile (req, res, file) {
  const size = statSync(file).size
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
  const start = m ? Number(m[1]) : 0
  const end = m && m[2] ? Number(m[2]) : size - 1
  res.writeHead(m ? 206 : 200, {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  })
  createReadStream(file, { start, end }).pipe(res)
}
const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
const body = (req) =>
  new Promise((r) => {
    let b = ''
    req.on('data', (d) => { b += d })
    req.on('end', () => { try { r(JSON.parse(b || '{}')) } catch { r({}) } })
  })
const page = (list, start, size) => list.slice(start, start + size)

// ---------------------------------------------------------------- Plex

function plex (port) {
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const token = req.headers['x-plex-token'] || u.searchParams.get('X-Plex-Token')
    if (token !== TOKEN) return send(res, 401, { error: 'unauthorized' })
    const c = catalog()
    const p = u.pathname
    const start = Number(req.headers['x-plex-container-start'] ?? 0)
    const size = Number(req.headers['x-plex-container-size'] ?? 1e9)
    const media = (x) => [
      {
        container: extname(x.file).slice(1),
        videoCodec: 'h264',
        audioCodec: 'aac',
        audioChannels: 2,
        width: 640,
        height: 360,
        Part: [{ key: `/library/parts/${x.id}/1/file${extname(x.file)}`, file: x.file }],
      },
    ]
    if (p === '/') return send(res, 200, { MediaContainer: { friendlyName: 'Fake Plex', version: '1.41.0' } })
    if (p === '/library/sections') {
      return send(res, 200, {
        MediaContainer: {
          Directory: [
            { key: '1', type: 'movie', title: 'Films' },
            { key: '2', type: 'show', title: 'TV Shows' },
            { key: '3', type: 'artist', title: 'Music' },
          ],
        },
      })
    }
    const sec = /^\/library\/sections\/(\d+)\/all$/.exec(p)
    if (sec) {
      const type = u.searchParams.get('type')
      let list = []
      if (sec[1] === '1' && type === '1') {
        list = c.movies.map((m) => ({
          ratingKey: m.id,
          title: m.name,
          year: m.year,
          summary: `Plot of ${m.name}`,
          audienceRating: 7.5,
          thumb: `/library/metadata/${m.id}/thumb/1`,
          art: `/library/metadata/${m.id}/art/1`,
          duration: 150_000,
          addedAt: 1_700_000_000,
          Genre: [{ tag: 'Comedy' }],
          Guid: [{ id: 'imdb://tt1' }, { id: `tmdb://${9000 + Number(m.id)}` }],
          Media: media(m),
        }))
      }
      if (sec[1] === '2' && type === '2') {
        list = c.shows.map((s) => ({
          ratingKey: s.id,
          title: s.name,
          year: s.year,
          summary: `About ${s.name}`,
          thumb: `/library/metadata/${s.id}/thumb/1`,
          Genre: [{ tag: 'Drama' }],
        }))
      }
      if (sec[1] === '2' && type === '4') {
        list = c.episodes.map((e) => ({
          ratingKey: e.id,
          title: e.name,
          grandparentRatingKey: e.show,
          parentIndex: e.season,
          index: e.episode,
          summary: 'An episode',
          thumb: `/library/metadata/${e.id}/thumb/1`,
          duration: 60_000,
          addedAt: 1_700_000_100,
          Media: media(e),
        }))
      }
      return send(res, 200, { MediaContainer: { size: list.length, Metadata: page(list, start, size) } })
    }
    const one = /^\/library\/metadata\/(\d+)$/.exec(p)
    if (one && c.episodes.some((e) => e.id === one[1])) {
      const Marker = [
        { type: 'intro', startTimeOffset: 1000, endTimeOffset: 4500 },
        { type: 'bookmark', startTimeOffset: 0, endTimeOffset: 9000 },
      ]
      return send(res, 200, {
        MediaContainer: {
          Metadata: [{ ratingKey: one[1], ...(u.searchParams.get('includeMarkers') === '1' ? { Marker } : {}) }],
        },
      })
    }
    const part = /^\/library\/parts\/(\d+)\//.exec(p)
    if (part) {
      const x = [...c.movies, ...c.episodes].find((i) => i.id === part[1])
      return x ? sendFile(req, res, x.file) : send(res, 404, {})
    }
    if (/^\/library\/metadata\/\d+\/(thumb|art)\//.test(p)) {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PIXEL)
    }
    send(res, 404, {})
  }).listen(port, '127.0.0.1')
}

// ---------------------------------------------------------------- Jellyfin / Emby

function jellyfin (port, emby) {
  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x')
    const p = u.pathname
    const q = (k) =>
      u.searchParams.get(k) ?? [...u.searchParams].find(([n]) => n.toLowerCase() === k.toLowerCase())?.[1]
    // Jellyfin: only the Authorization header or ?ApiKey= (the older ways are off). Emby: X-Emby-Token or ?api_key=.
    const header = /Token="([^"]+)"/.exec(req.headers.authorization ?? '')?.[1]
    const token = emby
      ? (req.headers['x-emby-token'] || u.searchParams.get('api_key'))
      : (header || u.searchParams.get('ApiKey'))
    const identified = emby
      ? !!req.headers['x-emby-authorization']
      : /^MediaBrowser /.test(req.headers.authorization ?? '')
    if (p === '/System/Info/Public') {
      return send(res, 200, { ServerName: emby ? 'Fake Emby' : 'Fake Jellyfin', Version: emby ? '4.8.0' : '12.0.0' })
    }
    if (p === '/Users/AuthenticateByName' && req.method === 'POST') {
      const b = await body(req)
      if (!identified) return send(res, 400, { error: 'no client info' })
      return b.Username === USER.name && b.Pw === USER.password
        ? send(res, 200, { AccessToken: TOKEN, User: { Id: USER.id, Name: USER.name } })
        : send(res, 401, {})
    }
    if (/\/Images\//.test(p)) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PIXEL) }
    if (token !== TOKEN) return send(res, 401, { error: 'unauthorized' })
    const c = catalog()
    if (p === '/Users') return send(res, 200, [{ Id: USER.id, Name: USER.name, Policy: { IsAdministrator: true } }])
    const views = {
      Items: [
        { Id: 'v-movies', Name: 'Movies', CollectionType: 'movies' },
        { Id: 'v-tv', Name: 'Shows', CollectionType: 'tvshows' },
        { Id: 'v-music', Name: 'Music', CollectionType: 'music' },
      ],
    }
    if (!emby && p === '/UserViews' && q('userId') === USER.id) return send(res, 200, views)
    if (emby && p === `/Users/${USER.id}/Views`) return send(res, 200, views)
    const itemsPath = emby ? p === `/Users/${USER.id}/Items` : (p === '/Items' && q('userId') === USER.id)
    if (itemsPath) {
      const type = q('IncludeItemTypes')
      const parent = q('ParentId')
      const src = (x) =>
        [
          {
            Container: 'mov,mp4,m4a',
            Bitrate: 2_000_000,
            MediaStreams: [
              { Type: 'Video', Codec: 'h264', Width: 640, Height: 360, VideoRange: 'SDR' },
              { Type: 'Audio', Codec: 'aac', Channels: 2, Language: 'eng' },
            ],
          },
        ].map((s) => ({ ...s, Path: x.file }))
      let list = []
      if (parent === 'v-movies' && type === 'Movie') {
        list = c.movies.map((m) => ({
          Id: 'jm' + m.id,
          Name: m.name,
          ProductionYear: m.year,
          Overview: `Plot of ${m.name}`,
          CommunityRating: 8.1,
          Genres: ['Action', 'Comedy'],
          DateCreated: '2024-01-01T00:00:00Z',
          ImageTags: { Primary: 'abc' },
          BackdropImageTags: ['def'],
          ProviderIds: { Tmdb: String(9000 + Number(m.id)) },
          RunTimeTicks: 1_500_000_000,
          Container: 'mov,mp4,m4a',
          Path: m.file,
          MediaSources: src(m),
        }))
      }
      if (parent === 'v-tv' && type === 'Series') {
        list = c.shows.map((s) => ({
          Id: 'js' + s.id,
          Name: s.name,
          ProductionYear: s.year,
          Overview: `About ${s.name}`,
          Genres: ['Drama'],
          ImageTags: { Primary: 'abc' },
        }))
      }
      if (parent === 'v-tv' && type === 'Episode') {
        list = c.episodes.map((e) => ({
          Id: 'je' + e.id,
          Name: e.name,
          SeriesId: 'js' + e.show,
          ParentIndexNumber: e.season,
          IndexNumber: e.episode,
          RunTimeTicks: 600_000_000,
          Path: e.file,
          ImageTags: { Primary: 'abc' },
          MediaSources: src(e),
        }))
      }
      return send(res, 200, { Items: page(list, Number(q('StartIndex') ?? 0), Number(q('Limit') ?? 1e9)) })
    }
    // The parts to skip (Jellyfin: MediaSegments; Emby: marks among the chapters)
    const seg = /^\/MediaSegments\/je\d+$/.exec(p)
    if (seg && !emby) {
      return send(res, 200, {
        Items: [
          { Type: 'Intro', StartTicks: 10_000_000, EndTicks: 45_000_000 },
          { Type: 'Preview', StartTicks: 0, EndTicks: 60_000_000 },
        ],
      })
    }
    if (emby && p.startsWith(`/Users/${USER.id}/Items/je`) && q('Fields') === 'Chapters') {
      const mark = (MarkerType, s) => ({ MarkerType, StartPositionTicks: s * 10_000_000 })
      return send(res, 200, { Chapters: [mark('Chapter', 0), mark('IntroStart', 1), mark('IntroEnd', 4.5)] })
    }
    const v = /^\/Videos\/j[me](\d+)\/stream(\.\w+)?$/.exec(p)
    if (v && q('static') === 'true') {
      const x = [...c.movies, ...c.episodes].find((i) => i.id === v[1])
      return x ? sendFile(req, res, x.file) : send(res, 404, {})
    }
    send(res, 404, { error: 'no such route', path: p })
  }).listen(port, '127.0.0.1')
}

// ---------------------------------------------------------------- plex.tv sign-in

function plexTv (port) {
  const pins = new Map()
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (!req.headers['x-plex-client-identifier']) return send(res, 400, { error: 'client identifier required' })
    if (u.pathname === '/api/v2/pins' && req.method === 'POST') {
      const id = 1000 + pins.size
      pins.set(String(id), { code: 'code' + id, polls: 0 })
      return send(res, 201, { id, code: 'code' + id, authToken: null })
    }
    const m = /^\/api\/v2\/pins\/(\d+)$/.exec(u.pathname)
    const pin = m && pins.get(m[1])
    // "approved" on the second look
    if (pin && u.searchParams.get('code') === pin.code) {
      pin.polls++
      return send(res, 200, { id: Number(m[1]), code: pin.code, authToken: pin.polls >= 2 ? TOKEN : null })
    }
    send(res, 404, {})
  }).listen(port, '127.0.0.1')
}

if (arg('plex')) plex(Number(arg('plex')))
if (arg('jellyfin')) jellyfin(Number(arg('jellyfin')), false)
if (arg('emby')) jellyfin(Number(arg('emby')), true)
if (arg('plextv')) plexTv(Number(arg('plextv')))
console.log(`fake media servers: ${['plex', 'jellyfin', 'emby', 'plextv'].filter((k) => arg(k)).map((k) => `${k} :${arg(k)}`).join(', ')}  (token ${TOKEN}, user ${USER.name}/${USER.password})`)

// What was found in the security review of 0.3.0: what an admin outside puts in a playlist, a provider that sends
// without end or adds lines, what a kids profile and a viewer are told, and one address that takes every connection.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import https from 'node:https'
import net from 'node:net'
import { join } from 'node:path'
import { cookiesOf, device, sleep, start } from './ownServer.mjs'
import { fakeRouter } from './fakeRouter.mjs'
import { fakeAcme } from './fakeAcme.mjs'

/** (its https is on the next port, and the proof for a certificate on the one after) */
const PORT = 18803
const HOUR = 3600_000
const at = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'

// An admin outside may not have the server ask the home's devices, or read its disk. Reading a playlist keeps
// to that (`publicOnly`), playing what is in it doesn't.
test("what an admin outside puts in a playlist doesn't lead into the home network when it is played", async () => {
  const router = await device((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<html>wifi=abc123</html>') })
  const s = await start(PORT)
  try {
    const there = await s.away()
    await s.playlist(`#EXTM3U
#EXTINF:-1 catchup="default" catchup-days="3" catchup-source="${router.url}/archive?x",Hall
${router.url}/live
#EXTINF:-1,Film (2020)
${router.url}/film.mp4
`, there)
    const hall = (await s.call('GET', '/api/channels', null, there)).body[0]
    const start_ = Date.now() - 3 * HOUR
    const plan = await s.call('POST', '/api/play', { kind: 'catchup', id: hall.id, start: start_, stop: start_ + HOUR }, there)
    const read = plan.body?.url ? await s.call('GET', plan.body.url, null, there) : { text: '' }
    const film = (await s.call('GET', '/api/vod?kind=movie', null, there)).body[0]
    await s.call('GET', `/api/vod/movie/${encodeURIComponent(film.id)}/file`, null, there)
    await fetch(`${s.base}/api/live/${encodeURIComponent(hall.id)}`, { headers: there, signal: AbortSignal.timeout(4000) }).catch(() => undefined)
    assert.doesNotMatch(read.text, /wifi=/, 'the page of a device at home was handed out')
    assert.deepEqual(router.asked, [])
  } finally { await s.stop(); router.close() }
})

test("what an admin outside puts in a playlist isn't read from the server's disk", async () => {
  const s = await start(PORT)
  try {
    const video = join(s.dir, 'home-video.mp4')
    spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x240:d=5', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', video])
    const there = await s.away()
    await s.playlist(`#EXTM3U\n#EXTINF:-1 group-title="Movies",Film (2020)\n${video}\n`, there)
    const film = (await s.call('GET', '/api/vod?kind=movie', null, there)).body[0]
    const plan = await s.call('POST', '/api/play', { kind: 'movie', id: film.id, force: 'transcode', caps: { video: ['h264'], audio: ['aac'], containers: ['mp4'] } }, there)
    let bytes = 0
    if (plan.body?.url) {
      const r = await fetch(s.base + plan.body.url, { headers: there })
      const got = await r.arrayBuffer()
      if (r.ok) bytes = got.byteLength
    }
    assert.equal(bytes, 0, `${bytes} bytes of a film on the server's disk were handed out`)
  } finally { await s.stop() }
})

test('nor does a playlist handed in from outside for a source that was made at home', async () => {
  const router = await device((_q, r) => r.end('<html>wifi=abc123</html>'))
  const s = await start(PORT)
  try {
    const src = await s.playlist('#EXTM3U\n#EXTINF:-1,One\nhttp://127.0.0.1:1/a.ts\n')
    const there = await s.away()
    await s.call('POST', `/api/sources/${src.id}/upload`,
      `#EXTM3U\n#EXTINF:-1 catchup="default" catchup-days="3" catchup-source="${router.url}/archive?x",Hall\n${router.url}/live\n`,
      { ...there, 'content-type': 'text/plain' })
    let hall
    for (let i = 0; i < 50 && !hall; i++) { await sleep(200); hall = (await s.call('GET', '/api/channels', null, there)).body.find((c) => c.name === 'Hall') }
    const from = Date.now() - 3 * HOUR
    const plan = await s.call('POST', '/api/play', { kind: 'catchup', id: hall.id, start: from, stop: from + HOUR }, there)
    if (plan.body?.url) await s.call('GET', plan.body.url, null, there)
    assert.deepEqual(router.asked, [])
  } finally { await s.stop(); router.close() }
})

// A playlist that never ends is gathered whole in the memory of the server itself.
test('an HLS playlist that never ends is given up on', { skip: process.platform === 'win32' }, async () => {
  const piece = Buffer.alloc(1 << 20, '#EXTINF:6,\nseg.ts\n')
  const provider = await device((_q, r) => {
    r.setHeader('content-type', 'application/vnd.apple.mpegurl')
    const go = () => { while (!r.destroyed) if (!r.write(piece)) { r.once('drain', go); return } }
    go()
  })
  const s = await start(PORT)
  const ctrl = new AbortController()
  try {
    await s.playlist(`#EXTM3U\n#EXTINF:-1 catchup="default" catchup-days="3" catchup-source="${provider.url}/list.m3u8",Big\n${provider.url}/live.ts\n`)
    const [ch] = (await s.call('GET', '/api/channels', null, s.admin)).body
    const from = Date.now() - 7200_000
    const plan = (await s.call('POST', '/api/play', { kind: 'catchup', id: ch.id, start: from, stop: from + 3600_000 }, s.admin)).body
    const memory = () => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(s.proc.pid)]).stdout) / 1024
    const before = memory()
    let most = 0
    void fetch(s.base + plan.url, { headers: s.admin, signal: ctrl.signal }).then((r) => r.text()).catch(() => undefined)
    for (let i = 0; i < 40; i++) { await sleep(200); most = Math.max(most, memory()) }
    assert.ok(most - before < 250, `${Math.round(before)} MB became ${Math.round(most)} MB in 8 s`)
  } finally { ctrl.abort(); await s.stop(); provider.close() }
})

// A kids profile is refused an adult channel everywhere but in the guide's own endpoints.

test("a kids profile isn't told what is on a channel for adults, by its guide either", async () => {
  const s = await start(PORT)
  try {
    await s.playlist('#EXTM3U\n#EXTINF:-1 tvg-id="x.x" group-title="Adults XXX",Naughty Channel\nhttp://127.0.0.1:1/b.ts\n')
    const guide = (await s.call('POST', '/api/epg', { name: 'G', enabled: true }, s.admin)).body
    const now = Date.now()
    await s.call('POST', `/api/epg/${guide.id}/upload?name=g.xml`,
      '<?xml version="1.0"?><tv><channel id="x.x"><display-name>Naughty Channel</display-name></channel>'
      + `<programme start="${at(now - 6e5)}" stop="${at(now + 3e6)}" channel="x.x"><title>Naughty Show</title></programme></tv>`,
      { ...s.admin, 'content-type': 'text/xml' })
    let key
    for (let i = 0; i < 50 && !key; i++) { await sleep(200); key = (await s.call('GET', '/api/channels', null, s.admin)).body[0]?.epgKey }
    const made = (await s.call('POST', '/api/users', { name: 'Kid', password: 'kidkid12', kids: true }, s.admin)).body
    const kid = { cookie: cookiesOf(await s.call('POST', '/api/login', { userId: made.id, password: 'kidkid12' })) }
    const told = []
    for (const [method, path, body] of [
      ['GET', '/api/guide/channels'], ['POST', '/api/guide/now', { keys: [key] }], ['POST', '/api/programmes', { keys: [key] }],
    ]) if (/naughty/i.test((await s.call(method, path, body, kid)).text)) told.push(path)
    assert.deepEqual(told, [])
  } finally { await s.stop() }
})

// A provider's file ending goes into the playlist other apps are given as it came, line breaks and all.
test('a provider adds no lines of its own to the playlist for other apps', async () => {
  const provider = await device((q, r) => {
    const action = new URL(q.url, 'http://x').searchParams.get('action')
    r.setHeader('content-type', 'application/json')
    r.end(JSON.stringify(!action ? { user_info: { auth: 1, status: 'Active' }, server_info: {} }
      : action === 'get_vod_streams'
        ? [{ stream_id: 1, name: 'Good', category_id: '1', container_extension: 'mp4\n#EXTINF:-1,Injected\nhttp://evil.example/x.ts' }]
        : action === 'get_live_streams' ? [{ stream_id: 5, name: 'One', category_id: '1' }] : []))
  })
  const s = await start(PORT)
  try {
    await s.call('POST', '/api/sources', { type: 'xtream', name: 'X', enabled: true, server: provider.url, username: 'a', password: 'b', refresh: true }, s.admin)
    for (let i = 0; i < 50 && !(await s.call('GET', '/api/vod?kind=movie', null, s.admin)).body?.length; i++) await sleep(200)
    const { m3u } = (await s.call('GET', '/api/out/info', null, s.admin)).body
    const { pathname, search } = new URL(m3u)
    const list = (await s.call('GET', pathname + search)).text
    assert.match(list, /Good/)
    assert.doesNotMatch(list, /^http:\/\/evil\.example/m)
  } finally { await s.stop(); provider.close() }
})

// When an admin has a media server read again that is switched off, every profile (a kids one too) is sent its
// address in a message on the screen.
test("a media server that can't be reached is named to admins only", async () => {
  const s = await start(PORT)
  const ctrl = new AbortController()
  try {
    const made = (await s.call('POST', '/api/users', { name: 'Viewer', password: 'viewer12' }, s.admin)).body
    const viewer = { cookie: cookiesOf(await s.call('POST', '/api/login', { userId: made.id, password: 'viewer12' })) }
    let heard = ''
    void fetch(s.base + '/api/events', { headers: viewer, signal: ctrl.signal })
      .then(async (r) => { for await (const b of r.body) heard += Buffer.from(b) }).catch(() => undefined)
    const plex = await device((_q, r) => {
      r.setHeader('content-type', 'application/json')
      r.end(JSON.stringify({ MediaContainer: { friendlyName: 'Attic', Directory: [] } }))
    })
    const saved = await s.call('POST', '/api/servers', { type: 'plex', url: plex.url, token: 'x' }, s.admin)
    assert.equal(saved.status, 200, saved.text)
    await sleep(800)
    plex.close()
    heard = heard.slice(0, 200)
    await s.call('POST', `/api/servers/${saved.body.id}/sync`, {}, s.admin)
    await sleep(2500)
    assert.ok(heard.includes('hello'), 'the viewer is connected')
    assert.ok(!heard.includes(new URL(plex.url).host), heard.slice(200))
  } finally { ctrl.abort(); await s.stop() }
})

// 500 silent connections from one address keep everybody outside the home out, for two minutes a go.

test('one address that opens connections and says nothing keeps nobody else out', async () => {
    const router = await fakeRouter({ give: (w) => w === 443 ? PORT + 1 : undefined })
  const ca = await fakeAcme({ httpPort: PORT + 2 })
  const s = await start(PORT, { env: { BROADCASTR_TEST_ROUTER: JSON.stringify({ gateways: ['127.0.0.1'], pmpPort: router.port, upnp: [] }) } })
  const silent = []
  const ask = () => new Promise((resolve) => {
    const req = https.get({ host: '127.0.0.1', port: PORT + 1, path: '/api/status', rejectUnauthorized: false, agent: false, timeout: 3000 },
      (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (e) => resolve(e.code ?? e.message))
  })
  try {
    await s.call('PATCH', '/api/admin/settings', { acmeApi: ca.directory }, s.admin)
    await s.call('PATCH', '/api/admin/settings', { remote: 'ip' }, s.admin)
    for (let i = 0; i < 100; i++) {
      const { access } = (await s.call('GET', '/api/admin/remote', null, s.admin)).body
      if (access?.url && !access.doing) break
      await sleep(200)
    }
    assert.equal(await ask(), 200)
    for (let i = 0; i < 510; i++) { const c = net.connect(PORT + 1, '127.0.0.1'); c.on('error', () => undefined); silent.push(c) }
    await sleep(15_000)
    assert.equal(await ask(), 200, 'a quarter of a minute later nobody gets in')
  } finally { for (const c of silent) c.destroy(); await s.stop(); router.close(); ca.close() }
})

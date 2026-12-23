// Saving programmes that have already been shown, from the provider's catch-up archive: only with a
// stream to spare, given back at once when somebody wants to watch, and carried on afterwards from
// where it was. The provider here allows one stream and sends its archive slowly.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9954
const SERVER = 7759
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HOUR = 3600_000

let provider, server, dir, cookie = '', chans = []
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  const text = await r.text()
  if (!r.ok) throw Object.assign(new Error(`${method} ${url}: ${r.status} ${text}`), { status: r.status })
  return text ? JSON.parse(text) : null
}
async function until (what, fn, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(200)
  }
}
const named = (re) => chans.find((c) => re.test(c.name))
const booked = async (id) => (await api('GET', '/api/schedules')).find((s) => s.id === id)
const ask = (ch, start, title, length = HOUR / 2) =>
  api('POST', '/api/schedules/toggle', { kind: 'record', channelId: ch.id, start, stop: start + length, title })
const stats = async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).json()
const recorded = async (title) => (await api('GET', '/api/recordings')).find((r) => r.title === title)
const parts = () => readdirSync(join(dir, 'data', 'recordings')).filter((f) => f.endsWith('.part'))

function startServer () {
  return spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    {
      stdio: 'ignore',
      env: { ...process.env, BROADCASTR_SCHEDULER_SECONDS: '1', BROADCASTR_ARCHIVE_QUIET_SECONDS: '2' },
    }
  )
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-archive-'))
  provider = spawn(
    process.execPath,
    [
      path('../../../scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--max',
      '1',
      '--archive-rate',
      '4000',
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider-archive'),
    ],
    { stdio: 'ignore' }
  )
  server = startServer()
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await until('the provider', async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).ok, 300_000)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', { recordPaddingMinutes: 1, tunerLingerSeconds: 0 })
  await api('POST', '/api/sources', {
    name: 'One stream',
    type: 'xtream',
    enabled: true,
    server: `http://127.0.0.1:${PROVIDER}`,
    username: 'demo',
    password: 'demo',
    proxy: 'off',
    refresh: true,
  })
  chans = await until('channels', async () => {
    const c = await api('GET', '/api/channels')
    return c.length >= 4 && c
  })
})
after(async () => {
  provider?.kill()
  await cleanUp(server, dir)
})

test('only what is in the archive can be asked for', { skip }, async () => {
  await assert.rejects(ask(named(/Kids Zone/), Date.now() - 5 * HOUR, 'No archive'), (e) => e.status === 400)
  await assert.rejects(ask(named(/News 24 HD/), Date.now() - 5 * 24 * HOUR, 'Too long ago'), (e) => e.status === 400)
})

test(
  'gives its stream to whoever wants to watch, carries on afterwards, and ends up as a recording',
  { skip },
  async () => {
    const start = Math.floor((Date.now() - 5 * HOUR) / 60_000) * 60_000
    const { on, schedule } = await ask(named(/News 24 HD/), start, 'Last night')
    assert.equal(on, true)
    assert.equal(schedule.archive, true)
    await until('some of it to arrive', async () => (await booked(schedule.id)).percent >= 10)

    // The account's one stream is taken for this, and a viewer gets it all the same
    const live = await api('POST', '/api/play', { kind: 'live', id: named(/Kids Zone/).id })
    const ctl = new AbortController()
    const tv = await fetch(base + live.streamUrl, { headers: { cookie }, signal: ctl.signal })
    assert.equal(tv.status, 200)
    assert.ok((await tv.body.getReader().read()).value.length > 0, 'the channel plays')
    assert.equal((await booked(schedule.id)).status, 'pending')
    await sleep(3000)
    assert.equal((await booked(schedule.id)).status, 'pending', 'it waits while somebody watches')
    ctl.abort()
    await api('DELETE', `/api/tuners/${live.tuner.id}/viewers/${live.viewer}`)

    await until('it to be done', async () => (await booked(schedule.id)).status === 'done', 60_000)
    const { archive, refused } = await stats()
    assert.equal(refused, 0, 'never more streams than the account has')
    assert.match(archive[0].path, /^32\//, 'half an hour, and a minute before and after')
    assert.equal(archive[0].range, undefined)
    assert.match(archive.at(-1).range, /^bytes=[1-9]\d+-$/, 'the rest, not all of it again')

    const r = await recorded('Last night')
    assert.equal(r.status, 'done')
    assert.equal(r.programmeStart, start)
    assert.ok(Math.abs(r.duration - 120) < 3, `the whole file, once: ${r.duration} s`)
    assert.match(r.error, /only had 2 of its 30 minutes/)
    const file = await fetch(`${base}/api/recordings/${r.id}/file`, { headers: { cookie } })
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', '-'],
      { input: Buffer.from(await file.arrayBuffer()), maxBuffer: 1e8 }
    )
    assert.match(String(probe.stdout), /h264[\s\S]*aac/, 'Dolby sound made AAC, as for live recordings')
    assert.deepEqual(parts(), [])
    await assert.rejects(ask(named(/News 24 HD/), start, 'Last night'), (e) => e.status === 409, 'it is there already')
  }
)

test('a programme whose beginning has just left the archive: the rest of it is saved', { skip }, async () => {
  // Three days, says the provider; it keeps an hour less, and says "not found" to all of it
  const start = Date.now() - 71.5 * HOUR
  const { schedule } = await ask(named(/News 24 HD/), start, 'Late news', HOUR)
  await until('it to be done', async () => (await booked(schedule.id)).status === 'done')
  const rec = await recorded('Late news')
  assert.ok(rec.started > start + 0.4 * HOUR && rec.started < start + 0.7 * HOUR)
})

test('a version without an archive has that of the channel', { skip }, async () => {
  const start = Math.floor((Date.now() - 11 * HOUR) / 60_000) * 60_000
  // (one row for both, where the SD version can be chosen)
  const sd = named(/News 24 HD/).variants.find((v) => /SD/.test(v.name))
  assert.ok(!sd.archiveDays)
  // (by itself it is offered that too, or the seek bar wouldn't go back to the beginning of what is on)
  await api('POST', '/api/favorites/toggle', { itemId: sd.id, kind: 'live' })
  const alone = [...await api('GET', '/api/channels?group=fav'), await api('GET', `/api/channels/${sd.id}`)]
  await api('POST', '/api/favorites/toggle', { itemId: sd.id, kind: 'live' })
  assert.deepEqual(alone.map((c) => [c.id, c.archiveDays > 0]), [[sd.id, true], [sd.id, true]])
  const plan = await api('POST', '/api/play', { kind: 'catchup', id: sd.id, start, stop: start + HOUR / 2, caps: {} })
  const came = await fetch(base + plan.url, { headers: { cookie } })
  assert.equal(came.status, 200)
  await came.body.cancel()
  const { schedule } = await ask(sd, start, 'In the other one')
  await until('it to be done', async () => (await booked(schedule.id)).status === 'done')
  // (it stays a recording of the channel it was booked on)
  const rec = await recorded('In the other one')
  assert.deepEqual([rec.channelId, rec.channelName], [sd.id, sd.name])
  await assert.rejects(ask(sd, start, 'In the other one'), (e) => e.status === 409)
})

test('taken off the list, nothing of it is left; a restart only interrupts it', { skip }, async () => {
  const start = Math.floor((Date.now() - 8 * HOUR) / 60_000) * 60_000
  const { schedule } = await ask(named(/News 24 HD/), start, 'Never mind')
  await until('it to begin', async () => (await booked(schedule.id)).percent >= 5)
  assert.equal(parts().length, 1)
  assert.equal((await ask(named(/News 24 HD/), start, 'Never mind')).on, false)
  await until('the file to go', async () => parts().length === 0)
  assert.equal(await booked(schedule.id), undefined)

  const again = (await ask(named(/News 24 HD/), start - HOUR, 'Through a restart')).schedule
  await until('it to begin', async () => (await booked(again.id)).percent >= 10)
  const asked = (await stats()).archive.length
  const gone = new Promise((r) => server.once('exit', r))
  server.kill()
  await gone
  server = startServer()
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await until('it to be done', async () => (await booked(again.id)).status === 'done', 60_000)
  assert.match((await stats()).archive[asked].range, /^bytes=[1-9]/)
  assert.ok(Math.abs((await recorded('Through a restart')).duration - 120) < 3)
})

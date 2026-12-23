// Recordings on an account with one stream: which ones clash, two in a row on different channels,
// another showing in place of one that clashes, and what happens to whoever is watching.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9949
const SERVER = 7749
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SEC = 1000
const MIN = 60 * SEC

// ---------------------------------------------------------------- the sums

const built = await esbuild.build({
  entryPoints: [path('../src/record/clashes.ts')],
  bundle: true,
  format: 'esm',
  write: false,
})
const { clashesWith } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))
const book = (id, channelId, from, to) => ({ id, channelId, start: from * MIN, stop: to * MIN })
const ids = (list) => list.map((b) => b.id).join()

test('recordings clash when they need more channels at once than there are streams', () => {
  const a = book('a', '1', 0, 60), b = book('b', '2', 30, 90), c = book('c', '3', 45, 70)
  assert.equal(ids(clashesWith(b, [a], 1)), 'a')
  assert.equal(ids(clashesWith(a, [b], 1)), 'b', 'both ways round')
  assert.equal(ids(clashesWith(b, [a], 2)), '', 'two streams are enough for two')
  assert.equal(ids(clashesWith(b, [a, c], 2)), 'a,c', 'but not for three')
  assert.equal(ids(clashesWith(b, [a, c], 0)), '', 'no limit')
})
test('one after the other, or on the same channel, is no clash', () => {
  assert.equal(ids(clashesWith(book('b', '2', 60, 90), [book('a', '1', 0, 60)], 1)), '')
  assert.equal(ids(clashesWith(book('b', '2', 60, 90), [book('a', '1', 0, 61)], 1)), '', 'guides are not exact')
  assert.equal(ids(clashesWith(book('b', '1', 30, 90), [book('a', '1', 0, 60)], 1)), '')
  // Two others that never run together leave one of two streams free
  assert.equal(ids(clashesWith(book('b', '2', 0, 90), [book('a', '1', 0, 40), book('c', '3', 45, 90)], 2)), '')
  // A booking is not in its own way
  assert.equal(ids(clashesWith(book('a', '1', 0, 60), [book('a', '1', 0, 60)], 1)), '')
})

// ---------------------------------------------------------------- the server

let provider, server, dir, guide, last, cookie = '', chans = []
const events = []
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
async function until (what, fn, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(250)
  }
}
const named = (re) => chans.find((c) => re.test(c.name))
const booked = async (id) => (await api('GET', '/api/schedules')).find((s) => s.id === id)
const record = async (ch, start, stop, title) =>
  (await api('POST', '/api/schedules/toggle', { kind: 'record', channelId: ch.id, start, stop, title })).schedule
const event = (type, what = () => true) => until(type, async () => events.find((e) => e.type === type && what(e)))
async function listen () {
  const r = await fetch(base + '/api/events', { headers: { cookie } })
  let text = ''
  try {
    for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
      text += chunk
      const parts = text.split('\n\n')
      text = parts.pop()
      for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)))
    }
  } catch { /* the server stopped */ }
}
/**
 * Plays something and keeps reading, as a player does (a film no faster than it is wanted: `slowly`).
 * `ended` settles when the server lets go of it.
 */
async function watch (body, slowly = false) {
  const plan = await api('POST', '/api/play', body)
  const url = plan.streamUrl ?? plan.url
  const ctl = new AbortController()
  const r = await fetch(url.startsWith('/') ? base + url : url, { headers: { cookie }, signal: ctl.signal })
  assert.ok(r.ok, 'plays: ' + r.status)
  let over = false
  const ended = (async () => {
    try { for await (const part of r.body) if (slowly && part) await sleep(50) } catch { /* cut off */ }
    over = true
  })()
  return {
    was: plan.tuner && { tuner: plan.tuner.id, viewer: plan.viewer },
    ended,
    over: () => over,
    stop: () => ctl.abort(),
  }
}

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-clashes-'))
  provider = spawn(
    process.execPath,
    [
      path('../../../scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--max',
      '1',
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider-clashes'),
    ],
    { stdio: 'ignore' }
  )
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await until('the provider', async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).ok, 300_000)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', { recordPaddingMinutes: 1 })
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
  void listen()
})
after(async () => {
  provider?.kill()
  guide?.close()
  await cleanUp(server, dir)
})

test('a clash is told before and after it is set', { skip }, async () => {
  const at = Date.now() + 5 * 3600 * SEC
  const first = await record(named(/News 24 HD/), at, at + 60 * MIN, 'First')
  const want = { channelId: named(/Kids Zone/).id, start: at + 30 * MIN, stop: at + 90 * MIN, title: 'Second' }
  const c = await api('POST', '/api/schedules/check', want)
  assert.equal(c.limit, 1)
  assert.deepEqual(c.clashes.map((x) => x.title), ['First'])
  assert.equal((await api('POST', '/api/schedules/check', { ...want, start: at + 60 * MIN })).clashes.length, 0)
  const second = await record(named(/Kids Zone/), want.start, want.stop, 'Second')
  assert.equal((await booked(first.id)).clash[0].title, 'Second')
  assert.equal((await booked(second.id)).clash[0].title, 'First')
  for (const s of [first, second]) await api('DELETE', '/api/schedules/' + encodeURIComponent(s.id))
})

test('two in a row on different channels are both recorded', { skip }, async () => {
  const now = Date.now()
  const a = await record(named(/News 24 HD/), now - SEC, now + 14 * SEC, 'Ends first')
  const b = await record(named(/Kids Zone/), now + 14 * SEC, now + 40 * SEC, 'Right after')
  // The first has a minute extra at its end, which is when the second starts: that gives way
  await until('the first to be done', async () => (await booked(a.id))?.status === 'done', 40_000)
  await until('the second to run', async () => (await booked(b.id))?.status === 'active', 20_000)
  await sleep(4000)
  const running = (await api('GET', '/api/recordings')).find((r) => r.active)
  await api('POST', `/api/recordings/${running.id}/stop`)
  await until('the second to be done', async () => (await booked(b.id))?.status === 'done')
  const recs = await api('GET', '/api/recordings')
  for (const title of ['Ends first', 'Right after']) {
    const r = recs.find((x) => x.title === title)
    assert.equal(r.status, 'done', title)
    assert.ok(r.bytes > 100_000, title)
  }
})

test('whoever is watching is asked, and may keep watching', { skip }, async () => {
  const tv = await watch({ kind: 'live', id: named(/News 24 HD/).id })
  const start = Date.now() + 100 * SEC
  const s = await record(named(/Kids Zone/), start, start + 60 * SEC, 'Not now')
  const ask = await event('takeover', (e) => e.scheduleId === s.id)
  assert.equal(ask.goesAhead, true)
  assert.match(ask.watching.title, /News 24/)
  await api('POST', `/api/schedules/${encodeURIComponent(s.id)}/answer`, { record: false })
  assert.equal((await booked(s.id)).status, 'missed')
  await sleep(11 * SEC)
  assert.equal(tv.over(), false, 'still playing')
  tv.stop()
  last = tv.was
})

test('a recording takes the stream of a film, and says so', { skip }, async () => {
  await sleep(1500)
  const film = (await api('GET', '/api/vod?kind=movie&group=all')).find((m) => /mp4/.test(m.ext ?? ''))
  const tv = await watch({ kind: 'movie', id: film.id, replaces: last }, true)
  // (what is remembered of it comes first, and takes none)
  await until('the film to take the stream', async () => (await api('GET', '/api/now')).sources[0].inUse === 1)
  const now = Date.now()
  const s = await record(named(/Kids Zone/), now - SEC, now + 25 * SEC, 'Comes first')
  const told = await event('stopped', (e) => e.kind === 'vod')
  assert.match(told.why, /Comes first/)
  await tv.ended
  const rec = await until('the recording', async () => (await api('GET', '/api/recordings')).find((r) => r.active))
  assert.equal(rec.scheduleId, s.id)
  await api('POST', `/api/recordings/${rec.id}/stop`)
})

test('set to let people watch, a recording waits for them', { skip }, async () => {
  await api('PATCH', '/api/admin/settings', { recordingsPreempt: false })
  await sleep(2000)
  const tv = await watch({ kind: 'live', id: named(/News 24 HD/).id })
  const now = Date.now()
  const s = await record(named(/Kids Zone/), now - SEC, now + 5 * MIN, 'Waits')
  await until('waiting', async () => /Waiting/.test((await booked(s.id))?.error ?? ''))
  assert.equal(tv.over(), false)
  // They let it
  await api('POST', `/api/schedules/${encodeURIComponent(s.id)}/answer`, { record: true })
  await tv.ended
  await until('recording', async () => (await booked(s.id))?.status === 'active')
})

test('another showing of the same episode is found, and a series rule takes it by itself', { skip }, async () => {
  const hour = Math.ceil(Date.now() / (60 * MIN)) * 60 * MIN
  const time = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
  const prog = (ch, at, title, ep) =>
    `<programme start="${time(hour + at * 60 * MIN)}" stop="${time(hour + (at + 1) * 60 * MIN)}" channel="${ch}"><title>${title}</title>${ep ? `<episode-num system="onscreen">${ep}</episode-num>` : ''}</programme>`
  // The episode is on at 2 (beside the match), at 5 and, on the other channel, at 4; the news is never the same twice
  const xml = `<tv><channel id="one"><display-name>One</display-name></channel><channel id="two"><display-name>Two</display-name></channel>
    ${prog(
      'one',
      2, 'Space Doctor', 'S1E2'
    )}${prog('one', 3, 'Space Doctor', 'S1E3')}${prog('one', 5, 'Space Doctor', 'S1E2')}${prog('one', 6, 'News')}
    ${prog(
      'two',
      2, 'The Match'
    )}${prog('two', 4, 'Space Doctor', 'S1E2')}${prog('two', 6, 'The Final')}${prog('two', 8, 'News')}</tv>`
  const at = 'http://127.0.0.1:9950'
  const m3u = `#EXTM3U url-tvg="${at}/guide.xml"\n#EXTINF:-1 tvg-id="one",One\n${at}/1.ts\n#EXTINF:-1 tvg-id="two",Two\n${at}/2.ts\n`
  guide = createServer((req, res) => res.end(req.url.startsWith('/guide') ? xml : m3u)).listen(9950, '127.0.0.1')
  await api('POST', '/api/sources', {
    name: 'List',
    type: 'm3u',
    enabled: true,
    url: at + '/list.m3u',
    proxy: 'off',
    refresh: true,
  })
  const [one, two] = await until('its channels', async () => {
    const c = await api('GET', '/api/channels')
    const found = ['One', 'Two'].map((n) => c.find((x) => x.name === n))
    return found.every((x) => x?.epgKey) && found
  })
  const slot = (h) => ({ start: hour + h * 60 * MIN, stop: hour + (h + 1) * 60 * MIN })
  await record(two, slot(2).start, slot(2).stop, 'The Match')
  const want = { channelId: one.id, ...slot(2), title: 'Space Doctor', sub: 'S1E2' }
  const found = await until('the guide', async () => (await api('POST', '/api/schedules/check', want)).later)
  assert.equal(found.start, slot(5).start, 'the same episode, on the same channel')
  assert.equal(found.channelId, one.id)
  await record(two, slot(6).start, slot(6).stop, 'The Final')
  const news = await api('POST', '/api/schedules/check', { channelId: one.id, ...slot(6), title: 'News' })
  assert.equal(news.clashes.length, 1)
  assert.equal(news.later, undefined, 'a later edition of the news is something else')
  const rule = await api('POST', '/api/rules', {
    title: 'Space Doctor',
    channelId: one.id,
    channelName: 'One',
    newOnly: false,
  })
  const times = (await api('GET', '/api/schedules')).filter((s) => s.ruleId === rule.id).map((s) =>
    (s.start - hour) / (60 * MIN))
  assert.deepEqual(times, [3, 5])
})

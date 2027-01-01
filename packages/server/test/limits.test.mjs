// Connection rules on a one-stream account whose provider is awkward: it keeps counting a connection
// for 2.5 s after it closes, and refuses an extra one with HTTP 403 rather than 458. The provider
// also sells more logins of one stream each: a source may list them and use whichever is free.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PROVIDER = 9937
const SERVER = 7737
const base = `http://127.0.0.1:${SERVER}`
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const skip = !hasFfmpeg && 'needs ffmpeg'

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
/** Reads n bytes of a stream, then lets go of it. Returns how many came. */
async function readBytes (url, n) {
  const ctl = new AbortController()
  const r = await fetch(url, { headers: { cookie }, signal: ctl.signal })
  if (r.status !== 200) {
    const status = r.status
    ctl.abort()
    return -status
  }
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
const stats = async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).json()
let chans = []
const named = (re) => chans.find((c) => re.test(c.name))

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'bcr-limits-'))
  provider = spawn(
    process.execPath,
    [
      join(root, 'scripts/fake-provider.mjs'),
      '--port',
      String(PROVIDER),
      '--max',
      '1',
      '--logins',
      '3',
      '--linger',
      '2500',
      '--refuse',
      '403',
      '--dir',
      join(tmpdir(), 'broadcastr-fake-provider-limits'),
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
  await waitFor(() => fetch(`http://127.0.0.1:${PROVIDER}/stats`).then((r) => r.ok), 300_000)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('POST', '/api/sources', {
    name: 'Awkward',
    type: 'xtream',
    enabled: true,
    server: `http://127.0.0.1:${PROVIDER}`,
    username: 'demo',
    password: 'demo',
    proxy: 'off',
    refresh: true,
  })
  chans = await waitFor(async () => { const c = await api('GET', '/api/channels'); return c.length >= 4 && c })
})

after(async () => {
  provider?.kill()
  await cleanUp(server, dataDir)
})

/** The cookies of a browser of its own, signed in as the same person */
async function signedIn () {
  const cookies = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0])
  const { user } = await (await fetch(base + '/api/me', { headers: { cookie } })).json()
  const signIn = cookies(await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: user.id, password: 'pw' }),
  }))
  const own = cookies(await fetch(base + '/api/me', { headers: { cookie: signIn.join('; ') } }))
  assert.ok(own.length, 'it is given a cookie of its own')
  return [...signIn, ...own].join('; ')
}

/**
 * A browser of its own, signed in as the same person, with the page open (the server's events): a device, as the
 * server sees one. `as` is its cookie, `client` the page.
 */
async function browser () {
  const as = await signedIn()
  const stop = new AbortController()
  const events = await fetch(base + '/api/events', { headers: { cookie: as }, signal: stop.signal })
  let text = ''
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader()
  while (!/"type":"hello"/.test(text)) text += (await reader.read()).value ?? ''
  void (async () => { for (;;) if ((await reader.read()).done) break })().catch(() => {})
  const client = JSON.parse(/^data: (.*"type":"hello".*)$/m.exec(text)[1]).client
  const call = (method, path, body) => fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie: as },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }))
  return { as, call, client, stop: () => stop.abort() }
}

test('changing channel: a refusal right after the old connection closed is retried, not shown', { skip }, async () => {
  // (as our own player reads it: the address for other apps is one more viewer, whom the server may still count when
  // the next channel is asked for)
  const read = (plan) => readBytes(`${base}/api/tuners/${plan.tuner.id}/stream?v=${plan.viewer}`, 100_000)
  let cur = await api('POST', '/api/play', { kind: 'live', id: named(/News 24 HD/).id })
  assert.ok(await read(cur) >= 100_000, 'first channel plays')
  const order = [/Kids Zone/, /Euro Sport/, /News 24 HD/, /Kids Zone/]
  let last = { refused: 0 }
  for (const re of order) {
    const before = await stats()
    const next = await api('POST', '/api/play', {
      kind: 'live',
      id: named(re).id,
      replaces: { tuner: cur.tuner.id, viewer: cur.viewer },
    })
    const got = await read(next)
    assert.ok(got >= 100_000, `${re.source} plays after the change (got ${got})`)
    const st = await api('GET', `/api/tuners/${next.tuner.id}`)
    assert.ok(!st.error, `no error shown: ${st.error}`)
    const now = await stats()
    assert.ok(now.open <= 1, 'never more than the one connection')
    last = { refused: now.refused - before.refused }
    cur = next
  }
  // The server noticed this provider needs longer after a close and now waits by itself
  assert.equal(last.refused, 0, 'by the fourth change the provider is no longer asked too soon')
  await api('DELETE', `/api/tuners/${cur.tuner.id}/viewers/${cur.viewer}`)
})

/** What the web client does on a channel change: one player (lane), each change later than the last (turn) */
const zap = (re, lane, turn, signal) => fetch(base + '/api/play', {
  method: 'POST',
  signal,
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ kind: 'live', id: named(re).id, lane, turn }),
}).then(async (r) => ({ status: r.status, ...await r.json() }))

test('flicking through channels: the ones passed over never get the stream, the last one does', { skip }, async () => {
  await sleep(4500)
  const first = await zap(/News 24 HD/, 'p1', 1)
  assert.ok(await readBytes(base + first.streamUrl, 100_000) >= 100_000, 'the first channel plays')
  const before = await stats()
  // Two are passed over while the server is still waiting for the old connection to be forgotten:
  // one whose request the player drops, one it simply no longer wants
  const dropped = new AbortController()
  const one = zap(/Kids Zone/, 'p1', 2, dropped.signal).catch(() => null)
  await sleep(150)
  dropped.abort()
  const two = zap(/Movie Max/, 'p1', 3)
  await sleep(150)
  const last = await zap(/Euro Sport/, 'p1', 4)
  assert.equal(last.status, 200, `the last one is let in: ${last.error}`)
  assert.ok(await readBytes(base + last.streamUrl, 100_000) >= 100_000, 'the last channel plays')
  await one
  assert.equal((await two).code, 'superseded')
  const now = await stats()
  const asked = (re) => {
    const id = named(re).id.match(/\d+$/)[0]
    return (now.perChannel[id] ?? 0) - (before.perChannel[id] ?? 0)
  }
  assert.equal(asked(/Euro Sport/), 1)
  for (const re of [/Kids Zone/, /Movie Max/]) assert.equal(asked(re), 0, `${re.source} was never asked for`)
  // A request that was overtaken on its way here changes nothing
  assert.equal((await zap(/Kids Zone/, 'p1', 3)).code, 'superseded')
  const open = (await api('GET', '/api/now')).tuners.filter((t) => t.viewers)
  assert.deepEqual(open.map((t) => t.channelName), [named(/Euro Sport/).name])
  // One that had just started is closed as it is passed, not kept for later
  const next = await zap(/Kids Zone/, 'p1', 5)
  assert.ok(await readBytes(base + next.streamUrl, 100_000) >= 100_000)
  assert.equal((await api('GET', '/api/now')).tuners.length, 1)
  await api('DELETE', `/api/tuners/${next.tuner.id}/viewers/${next.viewer}`)
})

test('someone else waiting for a channel still gets it when the first to ask gives up', { skip }, async () => {
  await sleep(4500)
  const held = await zap(/News 24 HD/, 'p2', 1)
  const gone = zap(/Kids Zone/, 'p2', 2)
  await sleep(100)
  const other = zap(/Kids Zone/, 'p3', 1)
  await sleep(100)
  const back = zap(/Kids Zone/, 'p2', 3)
  assert.equal((await gone).code, 'superseded')
  const [a, b] = [await other, await back]
  assert.equal(a.status, 200, a.error)
  assert.equal(b.status, 200, b.error)
  assert.equal(a.tuner.id, b.tuner.id, 'one connection for both')
  assert.notEqual(a.tuner.id, held.tuner.id)
  for (const p of [a, b]) await api('DELETE', `/api/tuners/${p.tuner.id}/viewers/${p.viewer}`)
})

test('the only stream is in use: only a device that isn\'t the one using it is told so', { skip }, async () => {
  await sleep(4500)
  const [tv, phone] = [await signedIn(), await signedIn()]
  const source = async (as) => (await (await fetch(base + '/api/now', { headers: { cookie: as } })).json()).sources[0]
  const play = (as) => fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: as },
    body: JSON.stringify({ kind: 'live', id: named(/News 24 HD/).id }),
  }).then((r) => r.json())
  const leave = (p) => api('DELETE', `/api/tuners/${p.tuner.id}/viewers/${p.viewer}`)

  const onTv = await play(tv)
  assert.deepEqual([(await source(tv)).full, (await source(tv)).yours], [true, 1], 'the TV can have another channel')
  assert.deepEqual([(await source(phone)).full, (await source(phone)).yours], [true, 0], 'the phone can\'t')
  // Both on the same channel: neither can leave it without taking it from the other
  const onPhone = await play(phone)
  assert.equal((await source(tv)).yours, 0)
  await leave(onPhone)
  assert.equal((await source(tv)).yours, 1)
  // A channel nobody is on any more is in nobody's way
  await leave(onTv)
  assert.equal((await source(phone)).yours, (await source(phone)).inUse)
})

test('watching together: the device that leads changes channel, and the one that follows is not in its way', { skip }, async () => {
  await sleep(4500)
  const [tv, phone] = [await browser(), await browser()]
  const news = named(/News 24 HD/), kids = named(/Kids Zone/)
  const plans = []
  // (each its own player: the same lane would be one player changing its mind)
  const play = async (who, ch, turn) => {
    const lane = who === tv ? 'tv' : 'phone'
    const plan = (await who.call('POST', '/api/play', { kind: 'live', id: ch.id, lane, turn })).body
    plans.push(plan)
    return plan
  }
  const yours = async (who) => (await who.call('GET', '/api/now')).body.sources[0].yours
  try {
    const onTv = await play(tv, news, 1)
    const onPhone = await play(phone, news, 1)
    assert.equal(onPhone.tuner.id, onTv.tuner.id, 'both are on the one stream')
    assert.equal(await yours(tv), 0, 'on its own, the phone is in the way of the TV')
    // The phone keeps in step with the TV: where the TV goes it goes
    const id = (await phone.call('GET', '/api/remotes')).body[0].id
    assert.equal((await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })).body.ok, true)
    assert.equal(await yours(tv), 1, 'now it is not')
    assert.equal(await yours(phone), 0, 'the TV is still in the way of the phone: it leads')
    const next = await play(tv, kids, 2)
    assert.ok(next.tuner?.id && next.tuner.id !== onTv.tuner.id, JSON.stringify(next))
    // The new channel gets the provider's only stream, and comes
    await waitFor(async () => {
      const st = (await tv.call('GET', `/api/tuners/${next.tuner.id}?v=${next.viewer}`)).body
      assert.notEqual(st.status, 'error', st.error)
      return st.total > 0
    })
    // The phone's player hears why its channel ended: it waits for what the TV plays, and asks for nothing
    const old = await phone.call('GET', `/api/tuners/${onPhone.tuner.id}?v=${onPhone.viewer}`)
    assert.deepEqual([old.status, old.body.code], [410, 'gave_way'])
    // Somebody who doesn't follow is in the way as before
    await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: false })
    await play(phone, kids, 2)
    assert.equal(await yours(tv), 0)
  } finally {
    for (const p of plans) {
      if (p?.tuner) await api('DELETE', `/api/tuners/${p.tuner.id}/viewers/${p.viewer}`).catch(() => {})
    }
    tv.stop(); phone.stop()
  }
})

test("watching together: a provider's film is read once for both devices", { skip }, async () => {
  // (a channel that was left may still have the stream for a moment: it gives way, as to anybody)
  await sleep(3000)
  // (with the film kept on the disk the phone would be handed what the TV read, provider or not)
  await api('PATCH', '/api/admin/settings', { keepFilms: false })
  const [tv, phone] = [await browser(), await browser()]
  const film = (await waitFor(async () => {
    const all = await api('GET', '/api/vod?kind=movie&group=all')
    return all.length && all
  }))[0]
  const file = `${base}/api/vod/movie/${encodeURIComponent(film.id)}/file`
  /** Asks for the film from its beginning and keeps the answer open, as a player that plays it does */
  const reads = async (who, lane) => {
    const ctl = new AbortController()
    const r = await fetch(`${file}?lane=${lane}`, { headers: { cookie: who.as, range: 'bytes=0-' }, signal: ctl.signal })
    const first = r.ok ? (await r.body.getReader().read()).value?.length ?? 0 : 0
    return { status: r.status, first, done: () => ctl.abort() }
  }
  const open = []
  try {
    const onTv = await reads(tv, 'tv')
    open.push(onTv)
    assert.equal(onTv.status, 206)
    assert.equal((await stats()).open, 1)
    // By itself the phone can't have it: the provider's one stream is the TV's
    const alone = await reads(phone, 'phone')
    open.push(alone)
    // …and its player hears why, rather than trying every other way of playing it
    const why = (await phone.call('POST', '/api/play/problem', { kind: 'movie', id: film.id, what: 'x' })).body
    assert.equal(why.full, true)
    assert.match(why.why, /in use/)
    assert.ok(alone.status >= 400, 'refused: ' + alone.status)
    // (the film is short: all of it may have been sent by now, so what counts is that nobody asks for a second stream)
    const { refused } = await stats()
    const oneStream = async () => {
      const now = await stats()
      assert.ok(now.open <= 1, `${now.open} streams`)
      assert.equal(now.refused, refused, 'a second one was asked for')
    }
    // In step with the TV it reads the film through the TV's reader: still one stream at the provider
    const id = (await phone.call('GET', '/api/remotes')).body[0].id
    assert.equal((await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })).body.ok, true)
    const both = await reads(phone, 'phone')
    open.push(both)
    assert.equal(both.status, 206)
    assert.ok(both.first > 0, 'and the film comes')
    await oneStream()
    // The TV's browser hangs up, having enough in hand, and asks again: through what the phone reads by now
    onTv.done()
    await sleep(500)
    const again = await reads(tv, 'tv')
    open.push(again)
    assert.equal(again.status, 206)
    await oneStream()
  } finally {
    for (const o of open) o.done()
    tv.stop(); phone.stop()
    await api('PATCH', '/api/admin/settings', { keepFilms: true })
  }
})

test('watching together: a film that is repackaged on the way takes one stream for both devices too', { skip }, async () => {
  await sleep(3000)
  const [tv, phone] = [await browser(), await browser()]
  const film = (await api('GET', '/api/vod?kind=movie&group=all'))[0]
  const address = (lane) => `${base}/api/vod/movie/${encodeURIComponent(film.id)}/stream?mode=remux&t=0&lane=${lane}`
  /** Asks for the film repackaged and keeps the answer open, as a player does. Its status, and whether any came. */
  const plays = async (who, lane) => {
    const ctl = new AbortController()
    const r = await fetch(address(lane), { headers: { cookie: who.as }, signal: ctl.signal })
    const first = r.ok ? (await r.body.getReader().read()).value?.length ?? 0 : 0
    return { status: r.status, first, done: () => ctl.abort() }
  }
  const open = []
  try {
    const onTv = await plays(tv, 'tv')
    open.push(onTv)
    assert.equal(onTv.status, 200)
    assert.ok(onTv.first > 0)
    const before = (await stats()).refused
    // By itself the phone is one stream too many
    const alone = await plays(phone, 'phone')
    open.push(alone)
    // …and its player hears why, rather than trying every other way of playing it
    const why = (await phone.call('POST', '/api/play/problem', { kind: 'movie', id: film.id, what: 'x' })).body
    assert.equal(why.full, true)
    assert.match(why.why, /in use/)
    assert.ok(alone.status >= 400, 'refused: ' + alone.status)
    // In step with the TV, its ffmpeg reads the film through the TV's: the provider hears of one stream, as before
    const id = (await phone.call('GET', '/api/remotes')).body[0].id
    assert.equal((await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })).body.ok, true)
    const both = await plays(phone, 'phone')
    open.push(both)
    assert.equal(both.status, 200)
    assert.ok(both.first > 0, 'and the film comes')
    // …and so does an iPhone's, which is a set of pieces made by an ffmpeg of its own
    const pieces = `${base}/api/vod/movie/${encodeURIComponent(film.id)}/hls/index.m3u8?mode=remux&t=0&lane=iphone`
    const list = await fetch(pieces, { headers: { cookie: phone.as } })
    assert.equal(list.status, 200)
    assert.match(await list.text(), /#EXTINF/)
    const now = await stats()
    assert.ok(now.open <= 1, `${now.open} streams at the provider`)
    assert.equal(now.refused, before, 'and it refused nothing')
  } finally {
    for (const o of open) o.done()
    await phone.call('POST', '/api/hls/stop', { lane: 'iphone' })
    tv.stop(); phone.stop()
  }
})

test('watching together: the leader goes to another film while the other device holds the only stream', { skip }, async () => {
  await sleep(3000)
  const [tv, phone] = [await browser(), await browser()]
  const [first, next] = await api('GET', '/api/vod?kind=movie&group=all')
  const plays = async (who, film, lane) => {
    const ctl = new AbortController()
    const at = `${base}/api/vod/movie/${encodeURIComponent(film.id)}/stream?mode=remux&t=0&lane=${lane}`
    const r = await fetch(at, { headers: { cookie: who.as }, signal: ctl.signal })
    const some = r.ok ? (await r.body.getReader().read()).value?.length ?? 0 : 0
    return { some, said: r.ok ? '' : await r.text(), done: () => ctl.abort() }
  }
  const open = []
  try {
    // (the TV was paused long enough to have let go of it: the phone's ffmpeg has the stream)
    open.push(await plays(phone, first, 'phone'))
    assert.ok(open[0].some > 0)
    // (devices of the tests before may still be listed: the TV is the one the TV itself isn't told of)
    const seen = async (who) => (await who.call('GET', '/api/remotes')).body.map((d) => d.id)
    const others = await seen(tv)
    const id = (await seen(phone)).find((d) => !others.includes(d))
    await phone.call('POST', `/api/remotes/${id}/follow`, { client: phone.client, on: true })
    // It used to wait for the phone's stream, while the phone waited for it to begin
    const asked = await tv.call('POST', '/api/play', { kind: 'movie', id: next.id, lane: 'next', turn: 1 })
    assert.equal(asked.status, 200)
    open.push(await plays(tv, next, 'next'))
    assert.ok(open[1].some > 0, 'the next film comes: ' + open[1].said)
  } finally {
    for (const o of open) o.done()
    tv.stop(); phone.stop()
  }
})

test('catch-up goes through the same connection rules', { skip }, async () => {
  await sleep(4500) // the last channel's connection is closed and forgotten by the provider
  const news = named(/News 24 HD/)
  const kids = named(/Kids Zone/)
  const live = await api('POST', '/api/play', { kind: 'live', id: kids.id })
  assert.ok(await readBytes(base + live.streamUrl, 100_000) >= 100_000)
  const stop = Date.now() - 3600_000
  const plan = await api('POST', '/api/play', { kind: 'catchup', id: news.id, start: stop - 1800_000, stop })
  assert.equal(plan.type, 'ts')
  // Someone is watching the account's only stream: catch-up is refused by broadcastr (409), without
  // even trying the provider
  const before = await stats()
  assert.equal(await readBytes(base + plan.url, 50_000), -409)
  assert.equal((await stats()).refused, before.refused, 'the provider was not asked')
  // They stop watching: the idle channel is closed to make room, and catch-up plays
  await api('DELETE', `/api/tuners/${live.tuner.id}/viewers/${live.viewer}`)
  const got = await readBytes(base + plan.url, 50_000)
  assert.ok(got >= 50_000, `catch-up plays (got ${got})`)
  assert.ok((await stats()).open <= 1)

  // Somewhere else the account's stream is taken just then: waited for, not given up on at the first refusal
  await waitFor(async () => (await stats()).open === 0)
  const elsewhere = new AbortController()
  const other = await fetch(`http://127.0.0.1:${PROVIDER}/live/demo/demo/${kids.streamId}.ts`, { signal: elsewhere.signal })
  assert.equal(other.status, 200)
  const { refused } = await stats()
  setTimeout(() => elsewhere.abort(), 200)
  assert.ok(await readBytes(base + plan.url, 50_000) >= 50_000)
  assert.ok((await stats()).refused > refused, 'it was refused at first')
})

test('skipping in catch-up: the old stream ends at once, though the player has not let go of it', { skip }, async () => {
  await waitFor(async () => (await stats()).open === 0)
  const news = named(/News 24 HD/)
  const stop = Date.now() - 3600_000
  const start = stop - 1800_000
  const at = (minute, lane = 'tv') =>
    api('POST', '/api/play', { kind: 'catchup', id: news.id, start, stop, from: start + minute * 60_000, lane })
  /** A player that opens a stream and neither reads on nor closes it: a browser between two pieces of it */
  const hold = async (url) => {
    const r = await fetch(base + url, { headers: { cookie } })
    assert.equal(r.status, 200)
    const reader = r.body.getReader()
    assert.ok((await reader.read()).value.length > 0)
    return async () => { while (!(await reader.read()).done); return true }
  }
  const ends = await hold((await at(0)).url)
  assert.equal((await stats()).open, 1, 'the provider is still sending')

  // Another device of the same profile doesn't end it
  assert.equal(await readBytes(base + (await at(0, 'phone')).url, 1), -409)

  const later = await hold((await at(10)).url)
  assert.equal(await ends(), true, 'the first one is over')
  assert.equal((await stats()).open, 1)

  // On to a channel, which needs the stream too
  const live = await api('POST', '/api/play', { kind: 'live', id: named(/Kids Zone/).id, lane: 'tv' })
  assert.ok(await readBytes(base + live.streamUrl, 50_000) >= 50_000)
  assert.equal(await later(), true)
  await api('DELETE', `/api/tuners/${live.tuner.id}/viewers/${live.viewer}`)

  // Closing the player says so
  await hold((await at(20)).url)
  assert.equal((await api('POST', '/api/hls/stop', { lane: 'tv' })).ended, 1)
  assert.equal((await api('GET', '/api/now')).sources.find((x) => x.id === news.sourceId).inUse, 0)
  assert.equal((await api('POST', '/api/hls/stop', { lane: 'tv' })).ended, 0, 'and it is forgotten')
})

test("an iPhone's catch-up takes one connection, not some more to see how long it is", { skip }, async () => {
  await waitFor(async () => (await stats()).open === 0)
  await sleep(1500)
  const stop = Date.now() - 3600_000
  const before = await stats()
  const plan = await api('POST', '/api/play', {
    kind: 'catchup', id: named(/News 24 HD/).id, start: stop - 1800_000, stop, lane: 'iphone',
    caps: { video: ['h264'], audio: ['aac'], containers: ['mp4'], mse: false, ts: false, hls: true },
  })
  assert.equal(plan.type, 'hls')
  const playlist = await (await fetch(base + plan.url, { headers: { cookie } })).text()
  const first = Number(/#EXTINF:([\d.]+)/.exec(playlist)?.[1])
  assert.ok(first > 0.5, `there is something to play: ${playlist.slice(0, 400)}`)
  const now = await stats()
  assert.deepEqual([now.connections - before.connections, now.refused - before.refused], [1, 0])
  // It is known to be watched, or a recording that needs the stream would have nobody to ask for it
  const watched = async () => (await api('GET', '/api/now')).sessions.filter((x) => x.itemKind === 'catchup')
  assert.deepEqual((await watched()).map((x) => x.title), ['Catch-up'])
  await api('POST', '/api/hls/stop', { lane: 'iphone' })
  assert.deepEqual(await watched(), [])
})

// ---------------------------------------------------------------- more than one login

/** A source file bundled by itself, for testing its functions directly */
async function load (...path) {
  const out = join(mkdtempSync(join(tmpdir(), 'bcr-unit-')), 'unit.mjs')
  buildSync({
    entryPoints: [join(root, 'packages', ...path)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}
const play = (id) =>
  fetch(base + '/api/play', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ kind: 'live', id }),
  })
const limitOf = async (id) => (await api('GET', '/api/now')).sources.find((x) => x.id === id).limit
const stop = (p) => api('DELETE', `/api/tuners/${p.tuner.id}/viewers/${p.viewer}`)

test('how many streams a source allows: set by hand, else what the provider reports, else one', async () => {
  const { streamLimits, totalStreams } = await load('core', 'src', 'lib', 'logins.ts')
  const m3u = { type: 'm3u', url: 'http://tv.example/get.php?username=a&password=b' }
  assert.deepEqual(streamLimits(m3u), [1], 'nothing known: one stream, not "no limit"')
  assert.deepEqual(streamLimits({ ...m3u, maxConnections: 0 }), [0], 'told not to limit')
  assert.deepEqual(streamLimits({ type: 'xtream', account: { maxConnections: 3 } }), [3], 'the provider reports three')
  assert.deepEqual(
    streamLimits({ type: 'xtream', account: { maxConnections: 3 }, maxConnections: 2 }),
    [2],
    'a number set by hand wins'
  )
  assert.deepEqual(
    streamLimits({ type: 'xtream', account: { maxConnections: 0 } }),
    [1],
    'a provider that reports nothing useful'
  )
  assert.deepEqual(streamLimits({ type: 'library' }), [0], 'files on this computer are not a provider')
  assert.deepEqual(streamLimits(undefined), [0])
  const logins = [
    { username: 'c', password: 'd' },
    { username: 'e', password: 'f', account: { maxConnections: 2 } },
    { username: 'g', password: 'h', problem: 'refused' },
  ]
  assert.deepEqual(
    streamLimits({ type: 'xtream', username: 'a', password: 'b', logins }),
    [1, 1, 2, 0],
    'each login by itself; a refused one is not used'
  )
  assert.equal(totalStreams({ type: 'xtream', username: 'a', password: 'b', logins }), 4)
  // A playlist that doesn't show which login its addresses carry can't have it swapped
  assert.deepEqual(streamLimits({ type: 'm3u', url: 'http://tv.example/list.m3u', logins }), [1])
  assert.deepEqual(
    streamLimits({ type: 'm3u', url: 'http://tv.example/list.m3u', username: 'a', password: 'b', logins }),
    [1, 1, 2, 0]
  )
})

test('a film refused soon after a hang-up: the pause gets longer, also when the provider never gave in', async () => {
  const { ConnectionLimiter, REST_MS } = await load('server', 'src', 'net', 'limiter.ts')
  const limiter = new ConnectionLimiter(() => [1])
  const notes = []
  limiter.onNote = (_, what) => notes.push(what)
  const slot = await limiter.acquire('s', 'a film', { kind: 'vod', soon: true })
  const pause = () => { slot.hungUp(0); return Math.round(slot.rest() / 100) * 100 }
  assert.equal(pause(), REST_MS)
  slot.refused(4, 458, Date.now() + REST_MS)
  assert.deepEqual([slot.full(), slot.wasFull()], [458, true], 'it is left alone for a while')
  assert.equal(pause(), REST_MS + 400)
  // Somebody else's stream was in the way: that has nothing to do with the pause
  slot.refused(4, 458, Date.now() + 60_000)
  assert.equal(pause(), REST_MS + 400)
  // It gives films again
  slot.came()
  assert.deepEqual([slot.full(), slot.wasFull()], [undefined, false])
  // How long it takes to notice a hang-up is added, and holds until something else is seen
  slot.hungUp(1000)
  assert.ok(slot.rest() > REST_MS + 1300)
  slot.hungUp()
  assert.ok(slot.rest() > REST_MS + 1300, 'as the last time')
  assert.equal(pause(), REST_MS + 400)
  assert.match(notes[0], /^refused a film 4 times \(it answered 458\)\. Connections in the minute before: 0$/)
})

test('changing channel waits for the last one to be forgotten only where that could be one stream too many', async () => {
  const { ConnectionLimiter } = await load('server', 'src', 'net', 'limiter.ts')
  /** Opens a stream, and says whether it had to wait. */
  const open = async (limiter, kind = 'live') => {
    const at = Date.now()
    const slot = await limiter.acquire('s', 'one', { kind })
    return { slot, waited: Date.now() - at > 300 }
  }
  /** Opens a channel, closes it again, and says whether the next one had to wait */
  const change = async (limiter) => {
    (await open(limiter)).slot.release()
    return (await open(limiter)).waited
  }
  const one = async () => assert.equal(await change(new ConnectionLimiter(() => [1])), true, 'the only stream')
  const three = async () => {
    const limiter = new ConnectionLimiter(() => [3])
    assert.equal(await change(limiter), false, 'two are free')
    // One is open, one ended a moment ago: a third may be asked for. With two that ended, not.
    const next = await open(limiter)
    assert.equal(next.waited, false, 'one is still free')
    next.slot.release()
    assert.equal((await open(limiter)).waited, true, 'the provider may count three')
  }
  const film = async () => {
    // A film's connection was hung up on, and it asks for another place next: that makes two
    const limiter = new ConnectionLimiter(() => [2])
    const { slot } = await open(limiter, 'vod')
    slot.hungUp()
    assert.equal((await open(limiter)).waited, true, 'a film may have two')
  }
  const strict = async () => {
    const limiter = new ConnectionLimiter(() => [3])
    const { slot } = await open(limiter)
    slot.release()
    assert.equal(limiter.refusedSoonAfterClose('s'), true)
    assert.equal((await open(limiter)).waited, true, 'it refused one before')
  }
  const other = async () => {
    // The login that is ready goes first
    const limiter = new ConnectionLimiter(() => [2, 1])
    const { slot } = await open(limiter)
    slot.release()
    assert.equal((await open(limiter)).slot.login, 1)
  }
  await Promise.all([one(), three(), film(), strict(), other()])
})

test('a provider that goes on being full is asked for channels less and less often, whichever they are', async (t) => {
  const { ConnectionLimiter } = await load('server', 'src', 'net', 'limiter.ts')
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 })
  const limiter = new ConnectionLimiter(() => [1])
  const notes = []
  limiter.onNote = (_, what) => notes.push(what)
  const slot = await limiter.acquire('s', 'one', { kind: 'live' })
  assert.equal(limiter.channelAskIn('s', 0, true), 0, 'nothing is known against it')
  const waits = []
  for (let i = 0; i < 7; i++) {
    limiter.channelRefused('s', 0, 458)
    waits.push(limiter.channelAskIn('s', 0))
    t.mock.timers.tick(waits.at(-1))
    assert.equal(limiter.channelAskIn('s', 0), 0)
  }
  assert.deepEqual(waits, [1500, 2500, 4000, 10_000, 20_000, 30_000, 30_000])
  limiter.channelRefused('s', 0, 458)
  assert.equal(limiter.channelAskIn('s', 0, true), 10_000, 'another channel, just picked, waits less')
  assert.equal(slot.full(), 458, 'a film is told so at once')
  assert.match(notes[0], /goes on saying that its streams are all in use \(458\)/)
  // It gives one: all of that is over
  slot.came()
  assert.deepEqual([limiter.channelAskIn('s', 0), slot.full()], [0, undefined])
  assert.match(notes[1], /^refused a stream 8 times, .* for 98 s, then gave it$/)
  // And what was long ago says nothing about now
  limiter.channelRefused('s', 0, 458)
  t.mock.timers.tick(180_000)
  assert.equal(limiter.channelAskIn('s', 0), 0)
})

test('while it is waited for a stream, the provider is asked how many it counts, and the stream once one is free',
  async () => {
    const { HttpTsInput } = await load('server', 'src', 'stream', 'inputs.ts')
    const packets = Buffer.alloc(188 * 50)
    for (let i = 0; i < packets.length; i += 188) packets[i] = 0x47
    /** Full for 7 s. `says`: what the provider answers when asked whether a stream is free */
    const ask = async (says) => {
      const began = Date.now()
      let asked = 0
      const there = createServer((_req, res) => {
        asked++
        if (Date.now() - began < 7000) { res.writeHead(458); res.end() } else { res.writeHead(200); res.write(packets) }
      })
      await new Promise((r) => there.listen(0, '127.0.0.1', r))
      let refused = 0
      const input = new HttpTsInput(`http://127.0.0.1:${there.address().port}/`, () => 0, () => false, undefined, {
        refused: () => { refused++ }, came: () => { refused = 0 }, askIn: () => (refused ? 12_000 : 0), free: says,
      })
      await new Promise((r) => input.start({
        data: r, fatal: r, connected () {}, reconnecting () {}, waiting () {},
      }))
      input.stop()
      there.closeAllConnections()
      there.close()
      return { asked, seconds: Math.round((Date.now() - began) / 1000) }
    }
    const began = Date.now()
    const [knows, lies, silent] = await Promise.all([
      ask(async () => Date.now() - began > 7000), ask(async () => true), ask(async () => undefined),
    ])
    assert.deepEqual(knows, { asked: 2, seconds: 10 })
    assert.deepEqual(silent, { asked: 2, seconds: 12 })
    assert.equal(lies.asked, 3, 'one that says so and refuses all the same is not believed again')
  })

test('a channel that is simply gone makes no later channel change slower; one refused for a moment does', async () => {
  const { HttpTsInput } = await load('server', 'src', 'stream', 'inputs.ts')
  const packets = Buffer.alloc(188 * 50)
  for (let i = 0; i < packets.length; i += 188) packets[i] = 0x47
  /** Asks for a channel that is refused so often. How it ended, and whether the pause after a close got longer. */
  const ask = async (refusals) => {
    const there = createServer((_req, res) => {
      if (refusals-- > 0) { res.writeHead(404); res.end() } else { res.writeHead(200); res.write(packets) }
    })
    await new Promise((r) => there.listen(0, '127.0.0.1', r))
    let longer = false
    const input = new HttpTsInput(`http://127.0.0.1:${there.address().port}/`, () => 0, (learn) => {
      longer ||= !!learn
      return true
    })
    const ended = await new Promise((r) => input.start({
      data: () => r('plays'), fatal: () => r('gone'), connected () {}, reconnecting () {}, waiting () {},
    }))
    input.stop()
    there.closeAllConnections()
    there.close()
    return [ended, longer]
  }
  assert.deepEqual(await Promise.all([ask(99), ask(1), ask(0)]), [['gone', false], ['plays', true], ['plays', false]])
})

test('a stream address is rewritten for another login, and nothing else in it changes', async () => {
  const { swapLogin, loginUrl } = await load('core', 'src', 'lib', 'logins.ts')
  const from = { username: 'ann', password: 's3cret' }
  const to = { username: 'bob smith', password: 'p/w' }
  assert.equal(
    swapLogin('http://tv.example:8080/live/ann/s3cret/101.ts', from, to),
    'http://tv.example:8080/live/bob%20smith/p%2Fw/101.ts'
  )
  assert.equal(swapLogin('http://tv.example/ann/s3cret/101', from, to), 'http://tv.example/bob%20smith/p%2Fw/101')
  assert.equal(
    swapLogin('http://tv.example/timeshift/ann/s3cret/60/2026-01-02:03-04/101.ts', from, to),
    'http://tv.example/timeshift/bob%20smith/p%2Fw/60/2026-01-02:03-04/101.ts'
  )
  assert.equal(
    swapLogin('https://tv.example/play.php?username=ann&password=s3cret&token=a%2Bb+c~&id=5#x', from, to),
    'https://tv.example/play.php?username=bob%20smith&password=p%2Fw&token=a%2Bb+c~&id=5#x', 'the token is left byte for byte')
  // The same word for both: the field's name says which is which
  const same = { username: 'demo', password: 'demo' }
  assert.equal(
    swapLogin('http://tv.example/x?u=demo&pass=demo', same, to),
    'http://tv.example/x?u=bob%20smith&pass=p%2Fw'
  )
  assert.equal(
    swapLogin('http://tv.example/live/demo/demo/7.ts', same, to),
    'http://tv.example/live/bob%20smith/p%2Fw/7.ts'
  )
  // Nothing to swap: a CDN address without the login, something that is not a web address, a lone match
  for (const u of [
    'http://cdn.example/hls/index.m3u8', 'rtmp://tv.example/live/ann/s3cret',
    'http://tv.example/ann/other/1.ts',
  ]) {
    assert.equal(swapLogin(u, from, to), u)
  }
  const src = { type: 'm3u', url: 'http://tv.example/get.php?username=ann&password=s3cret', logins: [to] }
  assert.equal(
    loginUrl('http://tv.example/live/ann/s3cret/1.ts', src, 0),
    'http://tv.example/live/ann/s3cret/1.ts', "the source's own login: unchanged"
  )
  assert.equal(
    loginUrl('http://tv.example/live/ann/s3cret/1.ts', src, 1),
    'http://tv.example/live/bob%20smith/p%2Fw/1.ts'
  )
  assert.equal(
    loginUrl('http://tv.example/live/ann/s3cret/1.ts', src, 2),
    'http://tv.example/live/ann/s3cret/1.ts', 'no such login'
  )
})

test(
  'a provider with a login per stream: each stream takes a free login, and the limit is all of them together',
  { skip },
  async () => {
    await sleep(4500) // the earlier tests' connections are closed and forgotten by the provider
    const src = (await api('GET', '/api/sources'))[0]
    assert.equal(await limitOf(src.id), 1, 'one login, one stream')
    // A second login, and one the provider doesn't know: saving asks the provider about both
    await api('POST', '/api/sources', {
      ...src,
      logins: [{ username: 'demo2', password: 'pass2' }, { username: 'nobody', password: 'wrong' }],
    })
    const saved = await waitFor(async () => {
      const x = (await api('GET', '/api/sources'))[0]
      return x.logins?.[0]?.account && x.logins?.[1]?.problem && x
    })
    assert.equal(saved.logins[0].account.maxConnections, 1, 'the provider says how many streams the login allows')
    assert.match(saved.logins[1].problem, /did not accept/)
    assert.equal(await limitOf(src.id), 2, 'two working logins of one stream each; the refused one adds nothing')
    const test = await api('POST', '/api/sources/test', saved)
    assert.match(test.message, /Not accepted: nobody/)

    const before = await stats()
    const a = await (await play(named(/News 24 HD/).id)).json()
    const b = await (await play(named(/Kids Zone/).id)).json()
    const got = await Promise.all([readBytes(base + a.streamUrl, 100_000), readBytes(base + b.streamUrl, 100_000)])
    assert.ok(got.every((n) => n >= 100_000), `both play at once (${got})`)
    let now = await stats()
    assert.deepEqual([now.openBy.demo, now.openBy.demo2], [1, 1], 'one stream on each login')
    assert.equal(now.refused, before.refused, 'the provider never had to refuse one')

    // Both logins busy with channels people are watching: a third is turned down by broadcastr itself
    const third = await play(named(/Euro Sport/).id)
    assert.equal(third.status, 409)
    const body = await third.json()
    assert.equal(body.code, 'connection_limit')
    assert.match(body.error, /allows 2 streams/)
    // One viewer leaves: the third channel takes over that login
    await stop(a)
    const c = await (await play(named(/Euro Sport/).id)).json()
    assert.ok(await readBytes(base + c.streamUrl, 100_000) >= 100_000, 'the third channel plays once a login is free')
    now = await stats()
    assert.ok(now.openBy.demo <= 1 && now.openBy.demo2 <= 1, 'never two streams on one login')

    await stop(b)
    await stop(c)

    // Other profiles are not shown the logins
    const admin = cookie
    const guest = await api('POST', '/api/users', { name: 'Guest', role: 'user' })
    cookie = ''
    await api('POST', '/api/login', { userId: guest.id })
    const seen = JSON.stringify(await api('GET', '/api/sources'))
    cookie = admin
    assert.ok(!seen.includes('pass2') && !seen.includes('demo2'), 'extra logins stay with admins')
  }
)

test("a playlist with more logins: its addresses are rewritten for the login a stream is on", { skip }, async () => {
  // The channels of the test before stay tuned a little while after their viewers left, and this
  // is another source on the same provider logins: wait until they are closed and forgotten
  await waitFor(async () => (await api('GET', '/api/now')).channels.length === 0, 60_000)
  await sleep(3500)
  const url = `http://127.0.0.1:${PROVIDER}/get.php?username=demo&password=demo&type=m3u_plus`
  const list = await api('POST', '/api/sources', {
    name: 'List',
    type: 'm3u',
    enabled: true,
    url,
    proxy: 'off',
    logins: [{ username: 'demo3', password: 'pass3' }],
    refresh: true,
  })
  assert.equal(await limitOf(list.id), 2, 'one stream by default, and one more for the extra login')
  const mine = await waitFor(async () => {
    const c = (await api('GET', '/api/channels')).filter((x) => x.sourceId === list.id)
    return c.length >= 4 && c
  })
  const pick = (re) => mine.find((c) => re.test(c.name)).id
  const a = await (await play(pick(/News 24 HD/))).json()
  const b = await (await play(pick(/Kids Zone/))).json()
  const got = await Promise.all([readBytes(base + a.streamUrl, 100_000), readBytes(base + b.streamUrl, 100_000)])
  assert.ok(got.every((n) => n >= 100_000), `both play at once (${got})`)
  const now = await stats()
  assert.deepEqual([now.openBy.demo, now.openBy.demo3], [1, 1], "the second stream went out on the extra login")
  await stop(a)
  await stop(b)
  await api('DELETE', `/api/sources/${list.id}`)
})

// ---------------------------------------------------------------- pacing requests to an outside service (TMDB)

test('requests to an outside service are paced, and stop when it says "too many"', async () => {
  const { Pace } = await load('server', 'src', 'net', 'pace.ts')
  // 40 callers at once, 20 a second allowed: they start a twentieth of a second apart
  const pace = new Pace(20)
  const t0 = Date.now()
  const starts = []
  await Promise.all(Array.from({ length: 40 }, () => pace.turn().then(() => starts.push(Date.now() - t0))))
  starts.sort((a, b) => a - b)
  const mostInASecond = Math.max(...starts.map((s) => starts.filter((x) => x >= s && x < s + 1000).length))
  assert.ok(mostInASecond <= 21, `never more than 20 in a second (saw ${mostInASecond})`)
  assert.ok(starts[39] >= 1800, `40 requests took about two seconds (${starts[39]} ms)`)

  // "Too many": nobody goes for as long as the service asked, including one already waiting its turn
  const p2 = new Pace(20)
  await p2.turn()
  const waiting = p2.turn()
  assert.equal(p2.refused(1), 1000)
  const t1 = Date.now()
  await Promise.all([waiting, p2.turn()])
  assert.ok(Date.now() - t1 >= 950, `waited out the stop (${Date.now() - t1} ms)`)
  // Refused again straight away: the stop doubles; a request that gets through resets it
  assert.equal(p2.refused(1), 2000)
  p2.ok()
  assert.equal(p2.refused(), 2000, 'no time asked for: two seconds')
  assert.equal(new Pace(20, 5000).refused(30), 5000, 'never longer than the longest stop')
})

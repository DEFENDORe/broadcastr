// What is booked stays right: it follows its programme when the guide moves it, a series rule leaves what somebody
// took off, remembers what it has recorded and stops when it is turned off, and every recording has its own file.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const PROVIDER = 9967, LIST = 9969, SERVER = 7775
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const MIN = 60_000, HOUR = 60 * MIN

// Everything that is waited for comes before the first test: one that is there already runs meanwhile, and when
// those there are have finished, what is tidied up after the last test goes, the folder this is written to included.
const unit = mkdtempSync(join(tmpdir(), 'bcr-bookings-unit-'))
after(() => rmSync(unit, { recursive: true, force: true }))
await esbuild.build({
  stdin: {
    contents: `export * from './record/scheduler'; export * from './db/sqlite'`,
    resolveDir: path('../src'),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(unit, 'scheduler.mjs'),
  logLevel: 'silent',
})
const { Scheduler, Db } = await import(pathToFileURL(join(unit, 'scheduler.mjs')).href)

// ---------------------------------------------------------------- finding a programme again

const built = await esbuild.build({
  stdin: {
    contents: `export * from './follow'; export * from './titles'`,
    resolveDir: path('../src/record'),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { findAgain, normTitle } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64')
)
const on = (title, at, long = 60, ep) => ({ title, ep, start: at * HOUR, stop: at * HOUR + long * MIN })
const want = (title, at, sub) => ({ title, sub, start: at * HOUR, stop: (at + 1) * HOUR })

test('a programme is found again where the guide has it now', () => {
  const film = want('Big Film', 20)
  assert.equal(findAgain(film, [on('Big Film', 20)], 0).start, 20 * HOUR, 'where it was')
  assert.equal(findAgain(film, [on('News', 20), on('Big Film', 21)], 0).start, 21 * HOUR, 'an hour later')
  assert.equal(findAgain(film, [on('NEW: Big Film', 19.5), on('News', 20.5)], 0).start, 19.5 * HOUR, 'earlier')
  assert.equal(findAgain(film, [on('News', 20), on('Big Film', 26)], 0), 'gone', 'the next night is another showing')
  assert.equal(findAgain(film, [on('News', 12)], 0), undefined, 'the guide says nothing about that time')
  assert.equal(findAgain(film, [], 0), undefined)
})
test('an episode is followed by its number, not to another episode', () => {
  const two = want('Show', 20, 'S1E2')
  const guide = [on('Show', 20, 60, 'S1E1'), on('Show', 21, 60, 'S1E2'), on('Show', 22, 60, 'S1E3')]
  assert.equal(findAgain(two, guide, 0).start, 21 * HOUR)
  assert.equal(findAgain(two, [on('News', 20), on('Show', 22, 60, 'S1E3')], 0), 'gone')
  assert.equal(findAgain(two, [on('Show', 20, 60, 'S1E5')], 0).ep, 'S1E5', 'the guide put its number right')
})
test('titles are compared in any alphabet', () => {
  assert.equal(normTitle('Новости'), normTitle('НОВОСТИ!'))
  assert.notEqual(normTitle('Вести 24'), normTitle('Россия 24'))
  assert.notEqual(normTitle('نشرة الأخبار'), '')
  assert.equal(normTitle('New: The Café'), 'the cafe')
})

// ---------------------------------------------------------------- a guide is read
//
// The scheduler by itself, with a database of its own and a guide that is a list: a booking that can't be read, and a
// database that fails half-way, can't be had from a server that runs.

// (the scheduler itself is bundled at the top of this file, before any test is there to finish without it)
/** `listed`: what the guide has, in hours from now on (the titles of `on`) */
function scheduler (t, name, listed) {
  // (its own clocks stand still: nothing is due, and nothing fires)
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const from = Date.now()
  const db = new Db(join(unit, name + '.db'))
  const logged = []
  const told = []
  const s = new Scheduler(
    { db, log: (level, msg) => logged.push(`${level}: ${msg}`), changed: (tables) => told.push(...tables) },
    {
      channel: (id) => ({ id, name: 'One', sourceId: 'src', group: 'All', epgKey: 'g|one' }),
      programmes: {
        between: (key, a, b) => listed.map((p) => ({ ...p, start: from + p.start, stop: from + p.stop }))
          .filter((p) => p.start >= a && p.start <= b),
      },
    },
    { list: () => [], bookings: () => [] }, {}, { drop () {} }
  )
  const book = (title, at) => {
    const start = from + at * HOUR
    s.save({
      id: `record:one:${start}`, kind: 'record', channelId: 'one', channelName: 'One', title, start, stop: start + HOUR,
      status: 'pending', userId: 'u',
    })
  }
  /** What is booked, as "title at hours" */
  const booked = () => s.list().map((x) => `${x.title}@${(x.start - from) / HOUR}`).join()
  t.after(() => { s.close(); db.close() })
  return { s, db, book, booked, logged, told, id: (at) => `record:one:${from + at * HOUR}` }
}

test('a booking that can not be read does not keep the others from following the guide', (t) => {
  const { s, book, booked, logged } = scheduler(t, 'unread', [
    on('Match', 3), on('Big Film', 4), on('News', 5), on('Talk', 6), on('Quiz', 7),
  ])
  book('Big Film', 3)
  // (from before a title had to be a text: one of these kept every booking where it was, for everybody)
  book(7, 5)
  book('Quiz', 6)
  s.guideRead()
  assert.equal(booked(), 'Big Film@4,7@5,Quiz@7')
  s.guideRead()
  assert.equal(logged.filter((l) => /^warn: booking record:one:\d+ could not be looked up/.test(l)).length, 1, 'said once')
})

test('what is booked moves with the guide all at once, or stays where it was', (t) => {
  const { s, db, book, booked, logged, told, id } = scheduler(t, 'whole', [
    on('Match', 3), on('Big Film', 4), on('News', 6), on('Quiz', 7),
  ])
  book('Big Film', 3)
  book('Quiz', 6)
  // The second can't be written where it goes: the disk is full
  db.exec(`CREATE TRIGGER full BEFORE INSERT ON schedules WHEN NEW.id = '${id(7)}'
    BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`)
  told.length = 0
  s.guideRead()
  assert.equal(booked(), 'Big Film@3,Quiz@6', 'neither has left')
  assert.deepEqual(told, [], 'and no page is told of anything')
  assert.ok(logged.some((l) => /^warn: what is booked could not go with the guide: .*disk is full/.test(l)), logged.join())
  // With the next guide they go
  db.exec('DROP TRIGGER full')
  s.guideRead()
  assert.equal(booked(), 'Big Film@4,Quiz@7')
  assert.deepEqual(told, ['schedules'])
})

// ---------------------------------------------------------------- the server

let provider, server, list, dir, cookie = '', source, one
let programmes = []
const hour = Math.ceil((Date.now() + 5 * MIN) / HOUR) * HOUR
/** When something that is on now began, in hours from `hour` (which is the one after next, shortly before the next) */
const begun = () => hour - HOUR <= Date.now() ? -1 : -2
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
    await sleep(200)
  }
}
const time = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
/** `at`: hours from the next full hour on */
const xml = ({ title, at, long = 1, ep }) =>
  `<programme start="${time(hour + at * HOUR)}" stop="${time(hour + (at + long) * HOUR)}" channel="one">
  <title>${title}</title>${ep ? `<episode-num system="onscreen">${ep}</episode-num>` : ''}</programme>`
/** The guide says this from now on, and has been read */
async function guide (next) {
  programmes = next
  // (one with nothing in it is not taken, and says so)
  const read = async () => {
    const e = (await api('GET', '/api/epg')).find((x) => x.id.includes(source))
    return next.length ? e?.lastSync : e?.status
  }
  const was = await read()
  await api('POST', `/api/sources/${source}/refresh`)
  await until('the guide', async () => { const now = await read(); return now && now !== was })
  await sleep(300)
}
const schedules = async (title) => (await api('GET', '/api/schedules')).filter((s) => s.title === title)
/** What is booked of this, as "episode at hours" */
const booked = async (title) =>
  (await schedules(title)).filter((s) => s.status === 'pending').map((s) =>
    `${s.sub ?? ''}@${(s.start - hour) / HOUR}`).join()
const toggle = (kind, title, at, more = {}) =>
  api('POST', '/api/schedules/toggle', {
    kind, channelId: one.id, title, start: hour + at * HOUR, stop: hour + (at + 1) * HOUR, ...more,
  })

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-bookings-'))
  const node = (args) => spawn(process.execPath, args, { stdio: 'ignore' })
  provider = node([
    path('../../../scripts/fake-provider.mjs'), '--port', String(PROVIDER), '--max', '3',
    '--dir', join(tmpdir(), 'broadcastr-fake-provider-bookings'),
  ])
  server = node([
    path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data'),
  ])
  list = createServer((req, res) => res.end(req.url.startsWith('/guide')
    ? `<tv><channel id="one"><display-name>One</display-name></channel>${programmes.map(xml).join('')}</tv>`
    : `#EXTM3U url-tvg="http://127.0.0.1:${LIST}/guide.xml"\n#EXTINF:-1 tvg-id="one",One\n` +
      `http://127.0.0.1:${PROVIDER}/live/demo/demo/105.ts\n`)).listen(LIST, '127.0.0.1')
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await until('the provider', async () => (await fetch(`http://127.0.0.1:${PROVIDER}/stats`)).ok, 300_000)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  await api('PATCH', '/api/admin/settings', { recordPaddingMinutes: 0 })
  programmes = [{ title: 'Nothing', at: 30 }]
  await api('POST', '/api/sources', {
    name: 'List', type: 'm3u', enabled: true, url: `http://127.0.0.1:${LIST}/list.m3u`, proxy: 'off', refresh: true,
  })
  source = (await api('GET', '/api/sources')).find((s) => s.name === 'List').id
  one = await until('the channel', async () => (await api('GET', '/api/channels')).find((c) => c.epgKey))
})
after(async () => {
  provider?.kill(); list?.close()
  await cleanUp(server, dir)
})

test('what is booked goes where its programme goes', { skip }, async () => {
  await guide([{ title: 'Big Film', at: 3 }, { title: 'Quiz', at: 4 }, { title: 'Doctor', at: 6, ep: 'S1E2' }])
  await toggle('record', 'Big Film', 3)
  await toggle('remind', 'Quiz', 4)
  await toggle('record', 'Doctor', 6, { sub: 'S1E2' })
  await guide([
    { title: 'Match', at: 3 }, { title: 'Big Film', at: 4 }, { title: 'Quiz', at: 5 },
    { title: 'Doctor', at: 6, ep: 'S1E3' }, { title: 'Doctor', at: 7, long: 1.5, ep: 'S1E2' },
  ])
  assert.equal(await booked('Big Film'), '@4')
  assert.equal(await booked('Quiz'), '@5', 'a reminder too')
  assert.equal(await booked('Doctor'), 'S1E2@7')
  assert.equal((await schedules('Doctor'))[0].stop, hour + 8.5 * HOUR, 'as long as it is now')
  // It is taken out of the guide: somebody chose that time, so it is left alone
  await guide([{ title: 'Match', at: 3, long: 9 }])
  assert.equal(await booked('Big Film'), '@4')
  await guide([])
  assert.equal(await booked('Big Film'), '@4', 'and an empty guide changes nothing')
  for (const t of ['Big Film', 'Quiz', 'Doctor']) {
    for (const s of await schedules(t)) await api('DELETE', '/api/schedules/' + encodeURIComponent(s.id))
  }
})

test('a series rule follows the guide, and leaves what somebody took off', { skip }, async () => {
  const week = [
    { title: 'Space Doctor', at: 3, ep: 'S1E2' }, { title: 'Space Doctor', at: 8, ep: 'S1E3' },
    { title: 'Space Doctor', at: 12, ep: 'S1E2' },
  ]
  await guide(week)
  const rule = await api('POST', '/api/rules', { title: 'Space Doctor', channelId: one.id, channelName: 'One' })
  assert.equal(await booked('Space Doctor'), 'S1E2@3,S1E3@8')
  // The first one is put off by an hour, and the second dropped for good
  const later = [
    { title: 'Match', at: 3 }, { title: 'Space Doctor', at: 4, ep: 'S1E2' }, { title: 'Film', at: 8 },
    { title: 'Space Doctor', at: 12, ep: 'S1E2' },
  ]
  await guide(later)
  assert.equal(await booked('Space Doctor'), 'S1E2@4')
  // Taken off: neither this showing nor the same episode at another time
  const [s] = await schedules('Space Doctor')
  await api('DELETE', '/api/schedules/' + encodeURIComponent(s.id))
  await guide(later)
  assert.equal(await booked('Space Doctor'), '')
  // Wanted after all: the rule has it back
  await toggle('record', 'Space Doctor', 4, { sub: 'S1E2', on: true })
  assert.equal((await schedules('Space Doctor'))[0].ruleId, rule.id)
  await guide(later)
  assert.equal(await booked('Space Doctor'), 'S1E2@4')
  // It only made way for something else: the episode may be had when it is on again
  await api('DELETE', `/api/schedules/${encodeURIComponent(s.id)}?showing=1`)
  await guide(later)
  assert.equal(await booked('Space Doctor'), 'S1E2@12')
  // Turned off it records nothing; turned on again it does
  await api('POST', '/api/rules', { ...rule, enabled: false })
  assert.equal(await booked('Space Doctor'), '')
  await api('POST', '/api/rules', { ...rule, enabled: true })
  assert.equal(await booked('Space Doctor'), 'S1E2@12')
  await api('DELETE', '/api/rules/' + rule.id)
})

test('a time of day keeps a series rule to the showings around it', { skip }, async () => {
  const { isAround, aroundAsked } = await import('data:text/javascript;base64,' + Buffer.from((await esbuild.build({
    entryPoints: [path('../src/record/timeOfDay.ts')], bundle: true, format: 'esm', write: false,
  })).outputFiles[0].contents).toString('base64'))
  const eight = { at: 20 * 60, zone: 'America/Toronto' }
  assert.ok(isAround(eight, Date.UTC(2026, 0, 10, 1, 0)), 'in winter')
  assert.ok(isAround(eight, Date.UTC(2026, 6, 10, 0, 30)), 'in summer, half an hour later')
  assert.ok(!isAround(eight, Date.UTC(2026, 6, 10, 1, 30)))
  assert.ok(isAround({ at: 0, zone: 'UTC' }, Date.UTC(2026, 0, 10, 23, 30)), 'round midnight')
  for (const x of [null, 7, { at: 'x', zone: 'UTC' }, { at: 1440, zone: 'UTC' }, { at: 60, zone: 'Nowhere/Here' }]) {
    assert.equal(aroundAsked(x), undefined)
  }
  await guide([{ title: 'Daily News', at: 3 }, { title: 'Daily News', at: 9 }])
  const at = new Date(hour + 9 * HOUR)
  const rule = await api('POST', '/api/rules', {
    title: 'Daily News', around: { at: at.getUTCHours() * 60 + at.getUTCMinutes(), zone: 'UTC' },
  })
  assert.equal(await booked('Daily News'), '@9')
  // Extra minutes nobody chose are the server's own
  assert.deepEqual([rule.padBefore, rule.padAfter], [0, 0])
  await api('POST', '/api/rules', { ...rule, around: undefined })
  assert.equal(await booked('Daily News'), '@3,@9')
  await api('DELETE', '/api/rules/' + rule.id)
})

test('from one time to another: it is no programme, and follows none', { skip }, async () => {
  await guide([{ title: 'One', at: 3 }])
  const s = (await toggle('record', '', 3, { byTime: true })).schedule
  assert.deepEqual([s.title, s.byTime], [one.name, true], 'called as its channel is, with no name given')
  await toggle('record', 'Big Film', 5, { byTime: true })
  await guide([{ title: 'Match', at: 3 }, { title: one.name, at: 4 }, { title: 'Big Film', at: 6, long: 3 }])
  assert.equal(await booked(one.name), '@3')
  assert.equal(await booked('Big Film'), '@5')
  // Asked for again it is not taken off, nor taken for the one there is, which may end sooner
  await assert.rejects(toggle('record', 'Big Film', 5, { byTime: true }), /: 409 /)
  assert.equal(await booked('Big Film'), '@5')
  await assert.rejects(toggle('record', 'x', -3, { byTime: true }), /: 400 .*passed/)
  await assert.rejects(toggle('record', 'x', 3, { byTime: true, stop: hour + 40 * HOUR }), /: 400 .*a day long/)
  for (const t of [one.name, 'Big Film']) {
    for (const x of await schedules(t)) await api('DELETE', '/api/schedules/' + encodeURIComponent(x.id))
  }
})

test('a series in another alphabet is booked', { skip }, async () => {
  await guide([{ title: 'Новости', at: 3 }, { title: 'Вести 24', at: 4 }, { title: 'Россия 24', at: 5 },
    { title: 'Тихий район', at: 6 }, { title: '夜のニュース', at: 7 }])
  const rules = []
  for (const title of ['Новости', 'Вести 24', 'Тихий район', '夜のニュース']) rules.push(await api('POST', '/api/rules', { title }))
  assert.equal(await booked('Новости'), '@3')
  assert.equal(await booked('Вести 24'), '@4')
  assert.equal(await booked('Тихий район'), '@6')
  assert.equal(await booked('夜のニュース'), '@7')
  assert.equal(await booked('Россия 24'), '', 'that is another one')
  for (const r of rules) await api('DELETE', '/api/rules/' + r.id)
})

test('asked to record what is booked already, it stays booked', { skip }, async () => {
  await guide([{ title: 'Evening News', at: 3 }])
  assert.equal((await toggle('record', 'Evening News', 3, { on: true })).on, true)
  assert.equal((await toggle('record', 'Evening News', 3, { on: true })).on, true)
  // A reminder turned into a recording, when there is one
  const r = (await toggle('remind', 'Evening News', 3)).schedule
  await api('POST', `/api/schedules/${encodeURIComponent(r.id)}/swap`)
  assert.deepEqual((await schedules('Evening News')).map((s) => s.kind), ['record'])
  assert.equal((await toggle('record', 'Evening News', 3)).on, false, 'the button takes it off')
})

test('what makes no sense is not booked as it came', { skip }, async () => {
  const no = (p) => assert.rejects(p, /: 400 .*start and end/)
  await no(toggle('remind', 'Evening News', 3, { start: 'soon' }))
  await no(toggle('record', 'Evening News', 3, { stop: null }))
  await no(toggle('remind', 'Evening News', 3, { stop: hour }))
  // A title is a text whatever was sent, and a kind there isn't is a reminder: by it, a recording skipped the lock
  const odd = (await toggle('later', 7, 3, { sub: { no: 'text' } })).schedule
  assert.deepEqual([odd.kind, odd.title, odd.sub], ['remind', '7', undefined])
  await api('DELETE', '/api/schedules/' + encodeURIComponent(odd.id))
})

test('a rule remembers what it recorded, also once that is deleted', { skip }, async () => {
  const now = { title: 'Night Show', at: begun(), ep: 'S1E1' }
  // (on now: the hour that began up to an hour ago)
  await guide([{ ...now, long: 1.2 }, { title: 'Night Show', at: 5, ep: 'S1E1' }, { title: 'Night Show', at: 6, ep: 'S1E2' }])
  const rule = await api('POST', '/api/rules', { title: 'Night Show', channelId: one.id, channelName: 'One' })
  const rec = await until('recording', async () =>
    (await api('GET', '/api/recordings')).find((r) => r.active && r.size > 100_000), 40_000)
  await api('POST', `/api/recordings/${rec.id}/stop`)
  await until('finished', async () => (await api('GET', '/api/recordings')).find((r) => r.id === rec.id)?.status === 'done')
  await api('DELETE', '/api/recordings/' + rec.id)
  await api('POST', '/api/schedules/clear')
  await guide(programmes)
  assert.equal(await booked('Night Show'), 'S1E2@6')
  await api('DELETE', '/api/rules/' + rule.id)
})

test('what one profile set up another leaves alone, and a locked channel is not recorded without the PIN', { skip }, async () => {
  const admin = cookie
  const user = await api('POST', '/api/users', { name: 'Kim', role: 'user', password: 'pw' })
  await guide([{ title: 'Late Film', at: 4 }, { title: 'Early Film', at: 7 }])
  const rule = await api('POST', '/api/rules', { title: 'Late Film', channelId: one.id, channelName: 'One' })
  const rec = await api('POST', '/api/recordings/start', { channelId: one.id, minutes: 5 })
  try {
    cookie = ''
    await api('POST', '/api/login', { userId: user.id, password: 'pw' })
    const kim = cookie
    const no = (p) => assert.rejects(p, /: (403|423) /)
    await no(api('DELETE', '/api/rules/' + rule.id))
    await no(api('POST', '/api/rules', { ...rule, enabled: false }))
    await no(api('POST', `/api/recordings/${rec.id}/stop`))
    await no(api('POST', `/api/recordings/${rec.id}/extend`, { minutes: 5 }))
    await no(api('PATCH', '/api/recordings/' + rec.id, { title: 'Mine' }))
    // Whether a recording gets the stream of whoever is watching is for them to say, and they were not asked
    const [late] = await schedules('Late Film')
    const answer = (record) => api('POST', `/api/schedules/${encodeURIComponent(late.id)}/answer`, { record })
    assert.deepEqual([await answer(false), await answer(true)], [{}, {}])
    assert.equal(await booked('Late Film'), '@4', 'still booked')
    // One's own is one's own
    const own = await api('POST', '/api/rules', { title: 'Early Film', channelId: one.id, channelName: 'One' })
    await api('DELETE', '/api/rules/' + own.id)
    // Behind the lock nothing is recorded, and what was recorded there doesn't open
    cookie = admin
    await api('POST', '/api/parental/pin', { pin: '1234' })
    await api('POST', '/api/parental/lock', { kind: 'channel', id: one.id, locked: true })
    cookie = kim
    await no(api('POST', '/api/recordings/start', { channelId: one.id, minutes: 5 }))
    await no(toggle('record', 'Early Film', 7, { on: true }))
    await no(api('POST', '/api/rules', { title: 'Early Film', channelId: one.id, channelName: 'One' }))
    await no(api('GET', `/api/recordings/${rec.id}/file`))
  } finally {
    cookie = admin
    await api('POST', '/api/parental/lock', { kind: 'channel', id: one.id, locked: false, pin: '1234' }).catch(() => {})
    await api('DELETE', '/api/rules/' + rule.id)
    await api('POST', `/api/recordings/${rec.id}/stop`)
    await until('finished', async () =>
      (await api('GET', '/api/recordings')).find((r) => r.id === rec.id)?.status !== 'recording')
    await api('DELETE', '/api/recordings/' + rec.id)
  }
})

test('recorded twice in a minute: two files, and deleting one leaves the other', { skip }, async () => {
  const file = (r) => join(dir, 'data', 'recordings', r.file)
  const start = () => api('POST', '/api/recordings/start', { channelId: one.id, minutes: 5 })
  const get = async (id) => (await api('GET', '/api/recordings')).find((r) => r.id === id)
  const growing = (id) => until('something in it', async () => (await get(id))?.size > 100_000)
  const a = await start()
  await growing(a.id)
  await api('POST', `/api/recordings/${a.id}/stop`)
  await until('finished', async () => (await get(a.id)).status === 'done')
  const b = await start()
  await growing(b.id)
  assert.notEqual(a.file, b.file)
  // A player at the end of it is told whether there is more to come, and how long it is by now
  const told = async (id) => {
    const { headers } = await fetch(`${base}/api/recordings/${id}/file`, { method: 'HEAD', headers: { cookie } })
    return { growing: headers.get('x-growing'), seconds: Number(headers.get('x-duration')) }
  }
  assert.equal((await told(a.id)).growing, '0')
  const now = await told(b.id)
  assert.equal(now.growing, '1')
  assert.ok(now.seconds > 0 && now.seconds < 60, `${now.seconds} s`)
  await api('DELETE', '/api/recordings/' + a.id)
  assert.ok(!existsSync(file(a)))
  assert.ok(existsSync(file(b)))
  await api('POST', `/api/recordings/${b.id}/stop`)
  await until('finished', async () => (await get(b.id)).status === 'done')
  assert.ok((await get(b.id)).bytes > 100_000)
})

test('a booked recording deleted while it runs is off the schedule too', { skip }, async () => {
  const at = begun()
  await guide([{ title: 'Late Film', at, long: 3 }])
  await toggle('record', 'Late Film', at, { stop: hour + (at + 3) * HOUR })
  const rec = await until('recording', async () =>
    (await api('GET', '/api/recordings')).find((r) => r.active && r.title === 'Late Film'))
  await api('DELETE', '/api/recordings/' + rec.id)
  await until('off the schedule', async () => !(await schedules('Late Film')).length)
})

// What becomes of recordings and what is booked, with the real recorder, scheduler, rules, archive and routes over a
// database of their own, and a pretend channel, guide and clock: what "keep the newest" may delete, another
// recordings folder, "Record" on what is on now, a guide that changes meanwhile, a computer that slept, and what a
// kids profile hears of. No server and no ffmpeg.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const root = mkdtempSync(join(tmpdir(), 'broadcastr-rules-'))
const out = join(root, 'record.mjs')
// (how long a recording is, is for each test to say: `seconds`)
let seconds = 1
globalThis.probedSeconds = () => seconds
await build({
  stdin: {
    contents: `export { Recorder } from './record/recorder'
      export { Scheduler } from './record/scheduler'
      export { ArchiveCopies } from './record/archive'
      export { recordingRoutes } from './api/routes/recordings'
      export { UserData } from './data/userdata'
      export { HttpError } from './http/router'
      export { Db } from './db/sqlite'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
  plugins: [{
    name: 'no ffprobe',
    setup (b) {
      b.onLoad({ filter: /stream[\\/]probe\.ts$/ }, () => ({
        contents: 'export const probe = async () => ({ duration: await globalThis.probedSeconds(), video: {} })',
      }))
    },
  }],
})
const { Recorder, Scheduler, ArchiveCopies, UserData, recordingRoutes, HttpError, Db } = await import(pathToFileURL(out).href)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until (what, fn) {
  for (let i = 0; ; i++) {
    const got = await fn()
    if (got) return got
    assert.ok(i < 100, 'never: ' + what)
    await sleep(20)
  }
}
const MIN = 60_000, HOUR = 60 * MIN
const open = []
let count = 0
after(async () => {
  for (const r of open) { r.scheduler.close(); r.recorder.stopAll() }
  await sleep(100)
  for (const r of open) r.db.close()
  rmSync(root, { recursive: true, force: true })
})

const ADA = { id: 'ada', name: 'Ada', role: 'admin' }
const KIM = { id: 'kim', name: 'Kim', role: 'user' }
const TOT = { id: 'tot', name: 'Tot', role: 'user', kids: true }

function rig (dir = join(root, 'r' + ++count)) {
  mkdirSync(dir, { recursive: true })
  const db = new Db(join(dir, 'test.db'))
  const settings = { recordingsDir: '', recordPaddingMinutes: 0, recordingsPreempt: true }
  const listeners = []
  const notes = [], sent = []
  const users = [ADA, KIM, TOT]
  for (const u of users) db.run('INSERT OR IGNORE INTO users (id, name, created) VALUES (?, ?, 1)', u.id, u.name)
  const app = {
    db,
    settings,
    paths: { recordings: join(dir, 'recordings') },
    log () {},
    changed () {},
    toast: (text, kind, user) => sent.push({ type: 'toast', text, user }),
    events: { send: (e, user) => sent.push({ ...e, user }) },
    auth: { users: () => users, user: (id) => users.find((u) => u.id === id) },
    phone: { tell: (n) => notes.push(n.title), wants: () => false },
    limiter: { limitFor: () => 0, inUse: () => 0, quietFor: () => 0 },
    source: () => undefined,
    onSettings: (fn) => listeners.push(fn),
  }
  const tuner = {
    recordings: new Set(),
    startTime: Date.now(),
    closed: false,
    offsetAt: () => 0,
    keyframeBefore: (offset) => offset,
    liveOffset: () => 0,
    removeViewer () {},
    async * readFrom (_, signal) {
      yield Buffer.alloc(40_000)
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      throw Object.assign(new Error('given up'), { name: 'AbortError' })
    },
  }
  const tuners = {
    opened: 0,
    async open () { this.opened++; await this.gate; return tuner },
    inTheWay: () => undefined,
    makeWay () {},
  }
  const channels = {
    one: { id: 'one', name: 'One', sourceId: 'src', group: 'News', epgKey: 'g|one' },
    late: { id: 'late', name: 'Late', sourceId: 'src', group: 'XXX Adult', epgKey: 'g|late' },
  }
  const guide = { list: [] }
  const of = (key) => guide.list.filter((p) => p.epgKey === key)
  const queries = {
    channel: (id) => channels[id],
    versions: { withArchive: (c) => c },
    channelsByEpgKeyCached: () => new Map(Object.values(channels).map((c) => [c.epgKey, [c]])),
    guides: { guidesFirst: async () => {} },
    programmes: {
      current: (key, at) => of(key).find((p) => p.start <= at && p.stop > at),
      between: of,
      // (looked for in a thread of its own: the answer comes later)
      async called (asked) {
        await sleep(5)
        return asked.map(({ title, key }) => guide.list.filter((p) =>
          p.stop > Date.now() && p.title.toLowerCase() === title.toLowerCase()
            && (key === undefined || p.epgKey === key)))
      },
    },
  }
  const recorder = new Recorder(app, tuners)
  const archive = new ArchiveCopies(app, recorder)
  const scheduler = new Scheduler(app, queries, recorder, tuners, archive)
  Object.assign(queries, { catalog: { enabledIds: () => ['src'] }, kidsOk: () => true })
  app.settings.combineVariants = true
  app.versions = {}
  const userdata = new UserData(app, queries)
  const routes = {}
  const add = (method) => (path, fn) => { routes[`${method} ${path}`] = fn }
  recordingRoutes({
    r: { get: add('GET'), post: add('POST'), patch: add('PATCH'), del: add('DELETE') },
    app,
    s: { recorder, scheduler, queries, userdata },
    me: (ctx) => ctx.user,
    theirOwn: (ctx, owner) => {
      if (owner && owner !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'not yours')
    },
    checkParental () {},
  })
  const r = {
    dir, db, app, userdata, recorder, scheduler, archive, tuners, guide, channels, notes, sent, routes,
    one: channels.one,
    call: async (user, route, body, params = {}) => routes[route]({
      user, params, query: new URLSearchParams(), body: async () => body ?? {}, json: (x) => x,
    }),
    folder (to) { settings.recordingsDir = to; for (const fn of listeners) fn(settings, {}) },
    /** A recording there has been, `ago` hours back */
    had (id, ago, more = {}) {
      const start = Date.now() - ago * HOUR
      const rec = {
        id, title: 'Show', sub: id, channelId: 'one', channelName: 'One', group: 'News', started: start,
        ended: start + HOUR, bytes: 5e4, file: join('One', id + '.ts'), status: 'done', userId: 'ada',
        scheduleId: 'record:one:' + start, programmeStart: start, programmeStop: start + HOUR, ...more,
      }
      db.run('INSERT INTO recordings (id, data, started, status) VALUES (?, ?, ?, ?)', id, JSON.stringify(rec), start, 'done')
      mkdirSync(dirname(recorder.path(rec)), { recursive: true })
      writeFileSync(recorder.path(rec), id)
      return recorder.get(id)
    },
    ids: () => recorder.list().map((x) => x.id).sort().join(),
  }
  open.push(r)
  return r
}
/** What is on now, from half an hour ago until an hour from now */
const onNow = (more = {}) => ({
  title: 'Game', epgKey: 'g|one', start: Date.now() - 30 * MIN, stop: Date.now() + HOUR, ...more,
})
const noStream = async () => {
  throw Object.assign(new Error('All streams are in use.'), { code: 'connection_limit' })
}

test('only whole recordings are counted when the newest are kept', async () => {
  const r = rig()
  const rule = await r.scheduler.rules.save({ title: 'Show', keep: 1 }, 'ada')
  r.had('e1', 60, { ruleId: rule.id })
  const second = r.had('e2', 30, { ruleId: rule.id })
  r.had('e3', 2, { ruleId: rule.id, missing: 3500 })
  r.scheduler.rules.recorded(rule.id)
  assert.equal(r.ids(), 'e2,e3', 'the last whole one stays until another whole one is there')
  r.had('e4', 1, { ruleId: rule.id })
  r.scheduler.rules.recorded(rule.id)
  assert.equal(r.ids(), 'e4')
  assert.equal(existsSync(r.recorder.path(second)), false)
})

test('where somebody stopped in a recording is kept for them, and goes with it', async () => {
  const r = rig()
  // (an hour of the programme, and five minutes more)
  const rec = r.had('e1', 9, { duration: 3900 })
  const at = (position, user = ADA, id = 'e1') =>
    r.userdata.saveProgress(user.id, { itemId: id, kind: 'recording', position, duration: 3000, updated: 0, title: 'Show' })
  const listed = async (user) => (await r.call(user, 'GET /api/recordings'))[0].progress
  const goesOn = (user) => r.userdata.continueItems(user.id).map((c) => [c.kind, c.recording.id, c.progress.position])
  at(600)
  assert.deepEqual([(await listed(ADA)).position, (await listed(ADA)).duration], [600, 3900], 'as long as it is')
  assert.equal(await listed(KIM), undefined, 'for nobody else')
  assert.deepEqual([goesOn(ADA), goesOn(KIM)], [[['recording', 'e1', 600]], []])
  assert.deepEqual(r.userdata.continueItems('ada', ['movie', 'episode']), [], 'a page that does not know of them')
  // The programme is over, and only the extra minutes are left
  at(3550)
  assert.deepEqual(goesOn(ADA), [])
  r.userdata.mark('ada', 'recording', ['e1'], false)
  assert.equal(await listed(ADA), undefined)
  r.userdata.mark('ada', 'recording', ['e1'], true)
  assert.equal((await listed(ADA)).position, 3900)
  // Taken off the list, until it is played again
  at(600)
  r.userdata.hideContinue('ada', 'recording', 'e1')
  assert.deepEqual([goesOn(ADA), (await listed(ADA)).position], [[], 600])
  at(700)
  assert.equal(goesOn(ADA).length, 1)
  // A kids profile isn't offered what it may not play
  r.had('late', 5, { channelId: 'late', group: 'XXX Adult', duration: 3600 })
  at(600, TOT, 'late')
  at(600, TOT)
  assert.deepEqual(goesOn(TOT), [['recording', 'e1', 600]])
  // Deleted, also while it plays: the player says once more where it was
  r.recorder.delete(rec.id)
  at(800)
  assert.equal(r.db.get("SELECT COUNT(*) AS n FROM progress WHERE item_id = 'e1'").n, 0)
})

test('what is still being made has not been seen, however far somebody is', async () => {
  const r = rig()
  r.guide.list = [onNow()]
  const rec = await r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  r.userdata.saveProgress('kim', { itemId: rec.id, kind: 'recording', position: 100, duration: 100, updated: 0 })
  assert.equal(r.userdata.continueItems('kim').length, 1)
})

test('a channel that breaks off every time does not fill the disk', async () => {
  const r = rig()
  const rule = await r.scheduler.rules.save({ title: 'Show', keep: 2 }, 'ada')
  r.had('w', 90, { ruleId: rule.id })
  for (const n of [5, 4, 3, 2, 1]) r.had('p' + n, n * 10, { ruleId: rule.id, missing: 900 })
  r.scheduler.rules.recorded(rule.id)
  assert.equal(r.ids(), 'p1,p2,w', 'the newest two, and the last whole one')
})

test('recorded again right after it was stopped or deleted, it is a recording of its own', async (t) => {
  const r = rig()
  r.guide.list = [onNow()]
  const press = () => r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  const booked = () => r.scheduler.list().map((s) => s.status)
  const looked = []
  t.after(() => { globalThis.probedSeconds = () => seconds })
  // (looking at what was recorded takes until the test says so)
  globalThis.probedSeconds = () => new Promise((resolve) => looked.push(() => resolve(1)))
  for (const end of ['stop', 'delete']) {
    const first = await press()
    await until('something in it', () => r.recorder.size(first) > 0)
    looked.length = 0
    if (end === 'stop') r.recorder.stop(first.id, true); else r.recorder.delete(first.id)
    await until('it to be looked at', () => looked.length)
    const second = await press()
    assert.notEqual(second.id, first.id)
    looked[0]()
    await sleep(50)
    assert.deepEqual([booked(), r.recorder.activeAll().map((x) => x.id)], [['active'], [second.id]], end)
    // Its own end is the end of the booking
    looked.length = 0
    r.recorder.stop(second.id, true)
    await until('it to be looked at', () => looked.length)
    // (and from the guide, which books it instead)
    const { on } = r.scheduler.toggle('ada', 'record', r.one, r.guide.list[0], true)
    assert.equal(on, true)
    looked[0]()
    const third = await until('the next', () => r.recorder.activeAll()[0])
    await sleep(50)
    assert.deepEqual(booked(), ['active'])
    looked.length = 0
    r.recorder.stop(third.id, true)
    await until('it to be looked at', () => looked.length)
    looked[0]()
    await until('done', () => booked()[0] === 'done')
  }
})

test('with another recordings folder, those there are stay where they are and are found there', async () => {
  const r = rig()
  const [a, b, moved] = [r.had('a', 9), r.had('b', 8), r.had('moved', 7)]
  const was = r.recorder.path(a)
  const running = await r.recorder.start(r.one, { title: 'On', until: Date.now() + HOUR })
  const other = join(r.dir, 'other')
  // (one was carried over by hand before the setting was changed)
  mkdirSync(join(other, 'One'), { recursive: true })
  renameSync(r.recorder.path(moved), join(other, 'One', 'moved.ts'))
  const part = join(r.app.paths.recordings, '.saving-abc.part')
  writeFileSync(part, 'x')
  await sleep(50)
  r.folder(other)
  assert.equal(r.recorder.path(r.recorder.get('a')), was)
  assert.equal(r.recorder.path(r.recorder.get('moved')), join(other, 'One', 'moved.ts'))
  assert.equal(existsSync(part), false, 'the beginning of one from the archive goes')
  const ended = (id) => until('the end', () => {
    const x = r.recorder.get(id)
    return x.status !== 'recording' && x
  })
  r.recorder.stop(running.id, true)
  const done = await ended(running.id)
  assert.equal(done.status, 'done', done.error)
  const next = await r.recorder.start(r.one, { title: 'Next', until: Date.now() + HOUR })
  await until('its file, in the new folder', () => existsSync(join(other, next.file)))
  r.recorder.stop(next.id, true)
  await ended(next.id)
  // Back to the usual folder: those of both are found
  r.folder('')
  assert.ok(r.recorder.list().every((x) => existsSync(r.recorder.path(x))))
  // Deleted, the file goes too; one carried over by hand afterwards is found in the folder that is used now
  r.recorder.delete('a')
  assert.equal(existsSync(was), false)
  r.folder(other)
  renameSync(join(r.app.paths.recordings, 'One', 'b.ts'), join(other, 'One', 'b.ts'))
  assert.equal(r.recorder.path(r.recorder.get(b.id)), join(other, 'One', 'b.ts'))
})

test('"Record" on what is on now is a booking, made once however often and by whomever it is asked for', async () => {
  const r = rig()
  const p = onNow()
  r.guide.list = [p]
  const start = (user, body) => r.call(user, 'POST /api/recordings/start', { channelId: 'one', ...body })
  const whole = { fromProgrammeStart: true }
  const [a, twice] = await Promise.all([start(ADA, whole), start(ADA, whole)])
  const b = await start(KIM, whole)
  assert.deepEqual([twice.id, b.id], [a.id, a.id])
  assert.deepEqual([a.until, a.programmeStart, a.userId], [p.stop, p.start, 'ada'])
  assert.equal(r.recorder.activeAll().length, 1)
  const [s] = r.scheduler.list()
  assert.deepEqual([s.status, s.start, s.stop], ['active', p.start, p.stop])
  // So many minutes is a recording of its own, as ever, and no booking
  const m = await start(KIM, { minutes: 30 })
  assert.notEqual(m.id, a.id)
  assert.equal(r.scheduler.list().length, 1)
  // Stopped by hand it is done, and nothing begins again
  await r.call(ADA, 'POST /api/recordings/:id/stop', {}, { id: a.id })
  await until('done', () => r.scheduler.get(s.id).status === 'done')
  await r.scheduler.tick()
  assert.equal(r.recorder.activeFor('one').some((x) => x.scheduleId), false)
})

test('no stream for it: whoever pressed "Record" is told, and what was booked before stays booked', async () => {
  const r = rig()
  const p = onNow()
  r.guide.list = [p]
  r.tuners.open = noStream
  const start = () => r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  await assert.rejects(start(), /All streams/)
  assert.deepEqual(r.scheduler.list(), [])
  r.scheduler.save({
    id: 'record:one:' + p.start, kind: 'record', channelId: 'one', channelName: 'One', title: 'Game', start: p.start,
    stop: p.stop, status: 'pending', userId: 'kim',
  })
  await assert.rejects(start(), /All streams/)
  assert.deepEqual(r.scheduler.list().map((s) => [s.status, s.userId]), [['pending', 'kim']])
})

test('a server started again goes on recording, and what was before the press is not missing', async () => {
  const r = rig()
  r.guide.list = [onNow()]
  const a = await r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  await until('something in it', () => r.recorder.size(a) > 0)
  r.scheduler.close()
  r.recorder.stopAll()
  await sleep(100)
  // (the same database, read by the next one)
  const next = rig(r.dir)
  next.guide.list = r.guide.list
  const first = next.recorder.get(a.id)
  assert.equal(first.status, 'done')
  assert.ok(first.missing > 3500 && first.missing < 3700, `the hour after it, not what was before: ${first.missing}`)
  await next.scheduler.tick()
  assert.equal(next.recorder.activeFor('one').length, 1)
})

test('what is being recorded goes on when the guide has it end later, and never ends sooner', async () => {
  const r = rig()
  const p = onNow()
  r.guide.list = [p]
  const rec = await r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  const now = () => r.recorder.activeFor('one').find((x) => x.id === rec.id)
  r.guide.list = [{ ...p, stop: p.stop - 30 * MIN }]
  await r.scheduler.guideRead()
  assert.equal(now().until, p.stop, 'never sooner')
  r.guide.list = [{ ...p, stop: p.stop + 2 * HOUR }]
  await r.scheduler.guideRead()
  assert.deepEqual([now().until, now().programmeStop], [p.stop + 2 * HOUR, p.stop + 2 * HOUR])
  assert.equal(r.scheduler.list()[0].stop, p.stop + 2 * HOUR)
  assert.equal(r.recorder.activeAll().length, 1)
})

test('the next programme of the same name is not taken for the one being recorded', async () => {
  const r = rig()
  const p = onNow({ title: 'News' })
  const next = { ...p, start: p.stop, stop: p.stop + HOUR }
  r.guide.list = [p, next]
  const rec = await r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  for (const start of [next.start, next.start - 5 * MIN]) {
    r.guide.list = [{ ...next, start }]
    await r.scheduler.guideRead()
    assert.equal(r.recorder.activeFor('one').find((x) => x.id === rec.id).until, p.stop)
  }
})

test('a rule does not record the same showing twice when the guide moves it a little', async () => {
  const r = rig()
  const p = onNow({ title: 'Race' })
  r.guide.list = [p]
  await r.scheduler.rules.save({ title: 'Race', channelId: 'one', padBefore: 0, padAfter: 0 }, 'ada')
  await r.scheduler.tick()
  assert.equal(r.recorder.activeAll().length, 1)
  const later = { ...p, start: p.start + 10 * MIN, stop: p.stop + 10 * MIN }
  r.guide.list = [later]
  await r.scheduler.guideRead()
  await r.scheduler.tick()
  assert.equal(r.recorder.activeAll().length, 1)
  assert.equal(r.recorder.activeAll()[0].until, later.stop)
  // Booked by hand at its new time, it is the one that runs already
  const { schedule } = r.scheduler.toggle('ada', 'record', r.one, later, true)
  assert.equal(schedule.start, p.start)
  assert.equal(r.scheduler.list().length, 1)
})

test('taken off while it waits for a stream, nothing of it is kept and nobody is told that it failed', async () => {
  const r = rig()
  let letIn
  r.tuners.gate = new Promise((resolve) => { letIn = resolve })
  const { schedule } = r.scheduler.toggle('ada', 'record', r.one, onNow(), true)
  await until('it to ask for the channel', () => r.tuners.opened)
  r.scheduler.takeOff(schedule.id)
  letIn()
  await sleep(200)
  assert.deepEqual([r.recorder.list(), r.scheduler.list(), r.notes], [[], [], []])
  assert.equal(r.recorder.activeAll().length, 0)
})

test('a computer that slept past the end of a recording does not call it missing', async (t) => {
  const r = rig()
  const real = Date.now
  t.after(() => { Date.now = real; seconds = 1 })
  const p = { title: 'Film', start: real() - 1000, stop: real() + HOUR }
  r.scheduler.toggle('ada', 'record', r.one, p, true)
  const rec = await until('it to run', () => r.recorder.activeAll()[0])
  await sleep(50)
  seconds = 3600
  Date.now = () => real() + 5 * HOUR
  r.recorder.stop(rec.id)
  await until('the end', () => r.recorder.get(rec.id).status === 'done')
  const done = r.recorder.get(rec.id)
  assert.deepEqual([done.ended, done.missing], [p.stop, undefined])
})

test('the same series rule made again is the one there is', async () => {
  const r = rig()
  const now = Date.now()
  const ep = (at) => ({ title: 'Show', ep: 'S1E1', epgKey: 'g|one', start: now + at * HOUR, stop: now + (at + 1) * HOUR })
  r.guide.list = [ep(1), ep(5)]
  const make = (user, more) => r.scheduler.rules.save({ title: 'Show', channelId: 'one', newOnly: true, ...more }, user)
  const first = await make('ada')
  assert.equal((await make('ada', { title: ' show ' })).id, first.id)
  assert.deepEqual([r.scheduler.rules.list().length, r.scheduler.list().length], [1, 1])
  assert.notEqual((await make('kim')).id, first.id, "another person's is theirs")
  assert.notEqual((await make('ada', { channelId: undefined })).id, first.id, 'so is one for every channel')
})

test('a rule looked up while somebody changes it books only what it is for by then, and nothing twice', async () => {
  const r = rig()
  const now = Date.now()
  const on = (title, at) => ({ title, epgKey: 'g|one', start: now + at * HOUR, stop: now + (at + 1) * HOUR })
  r.guide.list = [on('Show', 1), on('Other', 3)]
  const rule = await r.scheduler.rules.save({ title: 'Show', channelId: 'one' }, 'ada')
  const titles = () => r.scheduler.list().map((s) => s.title).join()
  assert.equal(titles(), 'Show')
  // A guide is read, and before the rules have looked in it this one is for something else
  const read = r.scheduler.guideRead()
  await Promise.all([read, r.scheduler.guideRead(), r.scheduler.rules.save({ ...rule, title: 'Other' }, 'ada')])
  assert.equal(titles(), 'Other')
  // …or gone
  r.guide.list.push(on('Other', 6))
  const again = r.scheduler.guideRead()
  r.scheduler.rules.remove(rule.id)
  await again
  assert.equal(titles(), '')
})

test('hundreds of showings are booked without holding anything up, and none for a rule taken away meanwhile', async () => {
  const r = rig()
  const now = Date.now()
  const shows = Array.from({ length: 10 }, (_, i) => 'Show ' + i)
  r.guide.list = shows.flatMap((title, s) => Array.from({ length: 50 }, (_, i) => (
    { title, epgKey: 'g|one', start: now + (i * 10 + s + 1) * HOUR, stop: now + (i * 10 + s + 2) * HOUR })))
  // (booked by the last of them all at once, as when a guide has been read)
  const { rules } = r.scheduler
  const look = rules.look.bind(rules)
  rules.look = async () => {}
  const made = []
  for (const title of shows) made.push(await rules.save({ title, channelId: 'one' }, 'ada'))
  let reads = 0
  const { booked } = r.scheduler.sharing
  r.scheduler.sharing.booked = function () {
    if (++reads === 2) rules.remove(made[9].id)
    return booked.call(this)
  }
  const { save } = r.scheduler
  r.scheduler.save = function (s) { const end = performance.now() + 1; while (performance.now() < end); return save.call(this, s) }
  let last = performance.now(), longest = 0
  const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now() }, 5)
  await look()
  clearInterval(beat)
  const list = r.scheduler.list()
  assert.equal(list.length, 450)
  assert.ok(!list.some((s) => s.title === 'Show 9'))
  assert.ok(reads > 5 && reads < 60, `${reads} times`)
  assert.ok(longest < 400, `${longest} ms`)
})

test('extra minutes of a rule: the server’s where nobody chose, and within what the dialog offers', async () => {
  const { scheduler } = rig()
  const { rules } = scheduler
  const pads = async (padBefore, padAfter) => {
    const x = await rules.save({ title: 'Show', padBefore, padAfter }, 'ada')
    return [x.padBefore, x.padAfter]
  }
  const all = [await pads(), await pads(0, 0), await pads(1e6, 1e6), await pads(-5, 'x')]
  assert.deepEqual(all, [[0, 0], [0, 0], [30, 60], [0, 0]])
  scheduler.app.settings.recordPaddingMinutes = 2
  assert.deepEqual([await pads(), await pads(0, 0), await pads(3, 'x')], [[2, 5], [0, 0], [3, 5]])
  await assert.rejects(rules.save({ title: ' ' }, 'ada'), /title/)
})

test('a copy from the archive that is far too short is no recorded episode', async () => {
  const r = rig()
  const start = Date.now() - 3 * HOUR
  const schedule = {
    id: 'record:one:' + start, kind: 'record', channelId: 'one', channelName: 'One', title: 'Show', sub: 'S1E1',
    start, stop: start + HOUR, status: 'active', archive: true, userId: 'ada', ruleId: 'rule',
  }
  const part = join(r.dir, 'part')
  writeFileSync(part, Buffer.alloc(40_000))
  seconds = 600
  // (all of it has come: what is left is to look at it and put it with the others)
  const o = await r.archive.keep({
    schedule, channel: r.one, from: start, to: start + HOUR, part, ctrl: new AbortController(), slot: null, proc: null,
  })
  seconds = 1
  assert.match(o.error, /only had 10 of its 60 minutes/)
  assert.equal(r.recorder.list()[0].missing, 3000)
})

test('which sound of a copy from the archive a browser takes', () => {
  const { archive } = rig()
  const taken = (...codecs) => archive.taken(codecs)
  assert.equal(taken('ac3', 'aac'), 'ac3', 'AAC further down does not help')
  assert.equal(taken('eac3', 'aac'), 'aac', 'what it does not know it passes over')
  assert.equal(taken('dts'), 'dts')
})

test('a kids profile hears nothing of what is in a category for adults', async () => {
  const r = rig()
  r.guide.list = [onNow({ title: 'Naughty', epgKey: 'g|late' }), onNow()]
  await r.call(ADA, 'POST /api/recordings/start', { channelId: 'late' })
  await r.call(ADA, 'POST /api/recordings/start', { channelId: 'one' })
  await r.scheduler.rules.save({ title: 'Naughty', channelId: 'late', channelName: 'Late', enabled: false }, 'ada')
  const titles = async (user) => {
    const got = []
    for (const what of ['recordings', 'schedules', 'rules']) {
      got.push((await r.call(user, 'GET /api/' + what)).map((x) => x.title).sort().join())
    }
    return got
  }
  assert.deepEqual(await titles(TOT), ['Game', 'Game', ''])
  assert.deepEqual(await titles(KIM), ['Game,Naughty', 'Game,Naughty', 'Naughty'])
  const preview = async (user) => (await r.call(user, 'POST /api/rules/preview', { title: 'Naughty' })).length
  assert.deepEqual([await preview(TOT), await preview(KIM)], [0, 1])
  // Nor is it told as it happens…
  const told = (title) => r.sent.filter((e) => e.type === 'recording' && e.title === title).map((e) => e.user)
  assert.deepEqual([told('Naughty'), told('Game')], [['ada', 'kim'], [undefined]])
  // …nor by what stands in the way of a recording of its own
  r.app.limiter.limitFor = () => 1
  r.channels.two = { ...r.one, id: 'two', name: 'Two' }
  const { clashes } = await r.call(TOT, 'POST /api/schedules/check', { ...onNow(), channelId: 'two' })
  assert.deepEqual(clashes.map((c) => c.title).sort(), ['Another recording', 'Game'])
})

test('a running recording that finds no stream keeps asking', async (t) => {
  const r = rig()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // (what is read breaks off at once: the channel has dropped, and somebody else has the stream when it is asked for)
  const gone = {
    recordings: new Set(), startTime: Date.now(), closed: true, offsetAt: () => 0, keyframeBefore: () => 0,
    removeViewer () {}, async * readFrom () { /* nothing more */ },
  }
  let asked = 0
  r.tuners.open = async () => (asked++ ? noStream() : gone)
  const rec = await r.recorder.start(r.one, { title: 'Long', until: Date.now() + 2 * HOUR })
  for (let i = 0; i < 60; i++) {
    for (let n = 0; n < 20; n++) await Promise.resolve()
    t.mock.timers.tick(5000)
  }
  assert.ok(asked > 40, `asked ${asked} times`)
  assert.equal(r.recorder.isActive(rec.id), true)
  t.mock.timers.reset()
  r.recorder.stop(rec.id, true)
})

test('a recording is given a name that is one, also while it is being made', async () => {
  const r = rig()
  const rec = await r.recorder.start(r.one, { title: 'Before', until: Date.now() + HOUR })
  await sleep(50)
  const name = (title) => r.call(ADA, 'PATCH /api/recordings/:id', { title }, { id: rec.id })
  for (const no of [{}, null, undefined, 7, '  ']) await assert.rejects(name(no), /needs a name/)
  await name(' After ')
  r.recorder.stop(rec.id, true)
  await until('the end', () => r.recorder.get(rec.id).status === 'done')
  assert.equal(r.recorder.get(rec.id).title, 'After')
})

test('what is finished is cleared off the list for whoever set it up, and by an admin for everybody', async () => {
  const r = rig()
  const start = Date.now() - 2 * HOUR
  for (const userId of ['ada', 'kim', 'tot']) {
    r.scheduler.save({
      id: 'record:one:' + userId, kind: 'record', channelId: 'one', channelName: 'One', title: userId, start,
      stop: start + HOUR, status: 'missed', userId,
    })
  }
  const left = () => r.scheduler.list().map((s) => s.userId).sort().join()
  await r.call(KIM, 'POST /api/schedules/clear')
  assert.equal(left(), 'ada,tot')
  await r.call(ADA, 'POST /api/schedules/clear')
  assert.equal(left(), '')
})

test('a download has its title in any alphabet, and its date', async () => {
  const r = rig()
  r.had('x', 3, { title: "Новости (вечер) 'A'", started: new Date(2026, 0, 2, 20, 15).getTime() })
  const headers = {}
  // (the name is said before the file is sent, and there is nobody here to send it to)
  try {
    await r.routes['GET /api/recordings/:id/file']({
      user: ADA, params: { id: 'x' }, query: new URLSearchParams('download=1'),
      res: { setHeader: (k, v) => { headers[k] = v } },
    })
  } catch { /* nobody to send it to */ }
  const said = headers['content-disposition']
  assert.match(said, /filename="[\x20-\x7e]+ 2026-01-02 2015\.ts"/)
  const name = /filename\*=UTF-8''(\S+)$/.exec(said)[1]
  assert.doesNotMatch(name, /['()*]/)
  assert.equal(decodeURIComponent(name), "Новости (вечер) 'A' 2026-01-02 2015.ts")
})

// Library folders that update by themselves: files that are added, still being copied, renamed and
// removed, and a drive that isn't there.
//   npm test   (npm run build first; needs ffmpeg)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7747
const base = `http://127.0.0.1:${SERVER}`
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const path = (p) => fileURLToPath(new URL(p, import.meta.url))

let dir, films, clip, server, cookie = '', lib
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
async function until (what, fn, ms = 25_000) {
  const end = Date.now() + ms
  for (;;) {
    if (await fn().catch(() => false)) return
    if (Date.now() > end) assert.fail('timed out: ' + what)
    await sleep(250)
  }
}
const titles = async () => (await api('GET', '/api/vod?kind=movie&group=all')).map((m) => m.name).sort()
const has = (...names) => async () => JSON.stringify(await titles()) === JSON.stringify(names)
const state = async () => (await api('GET', '/api/libraries')).find((l) => l.id === lib.id)
const film = (name) => { mkdirSync(join(films, name)); copyFileSync(clip, join(films, name, name + '.mp4')) }

before(async () => {
  if (skip) return
  dir = mkdtempSync(join(tmpdir(), 'bcr-library-'))
  films = join(dir, 'films')
  clip = join(dir, 'clip.mp4')
  mkdirSync(films)
  spawnSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10:duration=2', '-movflags',
    '+faststart', clip,
  ])
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore' }
  )
  await until('the server', async () => (await fetch(base + '/api/status')).ok)
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
  film('First Film (2001)')
  lib = await api('POST', '/api/libraries', { name: 'Films', kind: 'movies', paths: [films], enabled: true })
  await until('the first scan', has('First Film'))
})
after(() => cleanUp(server, dir))

test('a film put in the folder turns up by itself, and its poster when that comes later', { skip }, async () => {
  await until('watching', async () => (await state()).watching)
  film('Second Film (2002)')
  await until('the new film', has('First Film', 'Second Film'))
  const poster = async () =>
    (await api('GET', '/api/vod?kind=movie&group=all')).find((m) => m.name === 'Second Film').poster
  assert.ok(!await poster())
  writeFileSync(join(films, 'Second Film (2002)', 'poster.jpg'), 'picture')
  await until('its poster', poster)
})

test('a file still being copied waits until it is complete', { skip }, async () => {
  const whole = readFileSync(clip)
  const target = join(films, 'Slow Film (2003).mp4')
  const step = Math.ceil(whole.length / 10)
  for (let i = 0; i < 10; i++) {
    appendFileSync(target, whole.subarray(i * step, (i + 1) * step))
    await sleep(900)
    // (nothing is said about it while it grows)
    if (i < 9) assert.ok(!(await titles()).includes('Slow Film'), `not yet, after part ${i + 1}`)
  }
  await until('the copied film', has('First Film', 'Second Film', 'Slow Film'), 40_000)
  const m = (await api('GET', '/api/vod?kind=movie&group=all')).find((x) => x.name === 'Slow Film')
  assert.ok(m.duration > 1, 'and it was read as a whole')
})

test('renamed and removed files follow', { skip }, async () => {
  renameSync(join(films, 'Slow Film (2003).mp4'), join(films, 'Quick Film (2004).mp4'))
  await until('the new name', has('First Film', 'Quick Film', 'Second Film'))
  rmSync(join(films, 'Second Film (2002)'), { recursive: true })
  await until('the removal', has('First Film', 'Quick Film'))
})

test('two files taken for one film are matched apart, and are one again when asked', { skip }, async () => {
  // (a film's name is read from its folder when that has the year: two files in it are two copies of one title)
  const other = join(films, 'First Film (2001)', 'Another Film Altogether.mp4')
  copyFileSync(clip, other)
  const cards = async () => (await api('GET', '/api/vod?kind=movie&group=all')).filter((m) => m.name === 'First Film')
  const copies = async (id) =>
    (await api('GET', `/api/versions?kind=movie&id=${encodeURIComponent(id)}`)).map((v) => v.id).sort()
  await until('both files as one title', async () => (await cards())[0]?.versions?.length === 2)
  const [a, b] = (await cards())[0].versions.map((v) => v.id)
  const match = (ids, more) => api('POST', '/api/meta/match', { kind: 'movie', id: ids[0], ids, tmdbId: null, ...more })
  // The whole title given a match: still one title
  await match([a, b], { tmdbId: 7 })
  assert.deepEqual((await cards()).map((c) => c.versions?.length), [2])
  // One of them by itself: a title of its own, in the lists and on its page
  await match([b], { tmdbId: 8, alone: true })
  assert.equal((await cards()).length, 2)
  assert.deepEqual([await copies(a), await copies(b)], [[a], [b]])
  // …also with no match at all, which is how a film TMDB doesn't know is told from its namesake
  await match([b], { alone: true })
  assert.equal((await cards()).length, 2)
  assert.deepEqual([await copies(a), await copies(b)], [[a], [b]])
  // Given the match the other has, it is with it again
  await match([b], { tmdbId: 7, alone: true })
  assert.deepEqual([(await cards()).length, await copies(a)], [1, [a, b].sort()])
  // And apart once more, then automatic: by their names again, as before anybody chose
  await match([b], { tmdbId: 8, alone: true })
  assert.equal((await cards()).length, 2)
  await match([a, b], { auto: true })
  assert.deepEqual([(await cards()).length, await copies(b)], [1, [a, b].sort()])
  const art = await api('GET', `/api/art/movie/${encodeURIComponent(b)}`)
  assert.deepEqual([art.manual, art.alone, art.tmdbId], [undefined, undefined, undefined])
  rmSync(other)
  await until('one file again', async () => (await cards()).length === 1 && !(await cards())[0].versions)
})

test('a library with another name keeps its films, and its lock', { skip }, async () => {
  const listed = (name) => api('GET', `/api/vod?kind=movie&group=${encodeURIComponent(`lib:${lib.id}:movie:${name}`)}`)
  const before = await titles()
  assert.equal((await listed('Films')).length, before.length)
  await api('POST', '/api/parental/pin', { pin: '1234' })
  await api('POST', '/api/parental/lock', { kind: 'group', id: `lib:${lib.id}:movie:Films`, locked: true })
  await api('POST', '/api/libraries', { ...await state(), name: 'Attic' })
  assert.deepEqual((await listed('Attic')).map((m) => m.name).sort(), before, 'at once, not after a scan')
  const groups = (await api('GET', '/api/groups?kind=movie')).filter((g) => /Films|Attic/.test(g.name))
  assert.deepEqual(groups.map((g) => g.name), ['Attic'])
  assert.deepEqual((await api('GET', '/api/parental')).locks.groups.map((g) => g.key), [`lib:${lib.id}:movie:Attic`])
  await until('the scan', async () => !(await state()).scanning)
  assert.deepEqual((await listed('Attic')).map((m) => m.name).sort(), before, 'and still after it')
  await api('POST', '/api/parental/lock', { kind: 'group', id: `lib:${lib.id}:movie:Attic`, locked: false, pin: '1234' })
})

test('a drive that goes away takes no titles with it', { skip }, async () => {
  renameSync(films, films + '-away')
  await until('the message', async () => /can't be reached/.test((await state()).status ?? ''))
  assert.deepEqual(await titles(), ['First Film', 'Quick Film'])
  // Scanning by hand is no different: the folder isn't there
  await api('POST', `/api/libraries/${lib.id}/scan`)
  await sleep(1500)
  assert.deepEqual(await titles(), ['First Film', 'Quick Film'])
  renameSync(films + '-away', films)
  await api('POST', `/api/libraries/${lib.id}/scan`)
  await until('the message gone', async () => !(await state()).status)
  // Still watched after coming back
  film('Third Film (2005)')
  await until('a film after that', has('First Film', 'Quick Film', 'Third Film'))
  // Everything gone at once may be a drive that isn't mounted: believed only when asked
  for (const n of ['First Film (2001)', 'Third Film (2005)', 'Quick Film (2004).mp4']) {
    rmSync(join(films, n), { recursive: true })
  }
  await until('the question', async () => /is empty/.test((await state()).status ?? ''))
  assert.equal((await titles()).length, 3)
  await api('POST', `/api/libraries/${lib.id}/scan`)
  await until('gone', has())
})

test('a film moved to another folder of the library stays, and one in both outlives either copy', { skip }, async () => {
  const more = join(dir, 'more films')
  mkdirSync(more)
  film('Moved Film (2006)')
  lib = await api('POST', '/api/libraries', { ...await state(), paths: [films, more] })
  await until('the film', has('Moved Film'))
  const id = async () => (await api('GET', '/api/vod?kind=movie&group=all'))[0].id
  const was = await id()
  const scanned = async () => {
    const last = (await state()).lastScan
    await api('POST', `/api/libraries/${lib.id}/scan`)
    await until('the scan', async () => (await state()).lastScan !== last)
  }
  const plays = async () => (await fetch(`${base}/api/vod/movie/${encodeURIComponent(was)}/file`, { headers: { cookie } })).ok
  renameSync(join(films, 'Moved Film (2006)'), join(more, 'Moved Film (2006)'))
  await scanned()
  assert.deepEqual([await titles(), await id(), await plays()], [['Moved Film'], was, true])
  film('Moved Film (2006)')
  await scanned()
  assert.deepEqual(await titles(), ['Moved Film'], 'twice there, once in the list')
  rmSync(join(films, 'Moved Film (2006)'), { recursive: true })
  await scanned()
  assert.deepEqual([await titles(), await plays()], [['Moved Film'], true])
  rmSync(more, { recursive: true })
  lib = await api('POST', '/api/libraries', { ...await state(), paths: [films] })
  await until('gone', has())
})

test('samples, trailers and extras are left out, films and shows that only sound like it are not', async () => {
  const built = await esbuild.build({
    entryPoints: [path('../src/library/names.ts')], bundle: true, write: false, format: 'esm', platform: 'node',
  })
  const { isSample } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'))
  for (const p of [
    'The Big Short (2015)/The Big Short (2015).mkv', 'The.Interview.2014.1080p.mkv', 'Short Circuit (1986).mkv',
    'Interview with the Vampire (1994)/film.mkv', 'Free Samples (2012).mkv', 'Shorts/A Little Film (2010).mkv',
  ]) assert.equal(isSample(p), false, p)
  for (const p of [
    'Extras/Season 01/Extras - S01E01.mkv', 'Trailer Park Boys/Season 1/S01E02.mkv', 'Show/Season 2/Show - 2x03 - Interview.mkv',
    'Show/Season 2/Show - S02E04 -Short.mkv',
  ]) assert.equal(isSample(p, true), false, p)
  for (const p of [
    'Film (2001)/Sample/film.mkv', 'Film (2001)/sample.mkv', 'film.2001.1080p-sample.mkv', 'sample-film.2001.mkv',
    'Film (2001)/Film (2001)-trailer.mp4', 'Film (2001)/Trailers/one.mp4', 'Film (2001)/Behind The Scenes/one.mkv',
    'Film (2001)/Film-behindthescenes.mkv', 'Film (2001)/Shorts/one.mkv', 'Trailers/one.mp4', 'Film.2001.trailer.mkv',
  ]) assert.equal(isSample(p), true, p)
  assert.equal(isSample('Show/Extras/one.mkv', true), true)
})

test('switched off, a library is left alone', { skip }, async () => {
  await api('POST', '/api/libraries', { ...lib, watch: false })
  await sleep(1500)
  assert.equal((await state()).watching, false)
  film('Fourth Film (2006)')
  await sleep(7000)
  assert.deepEqual(await titles(), [])
})

// How Linux has to do it (a watcher for each folder), tried on every system
test('a watcher for each folder sees changes in all of them, also in ones made later', async () => {
  const out = await esbuild.build({
    entryPoints: [path('../src/library/watch.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  })
  const { FolderWatch, matters } = await import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text))
  const root = mkdtempSync(join(tmpdir(), 'bcr-watch-'))
  const sub = join(root, 'a'), later = join(root, 'b')
  mkdirSync(sub)
  await sleep(1500) // (macOS tells of things that happened just before)
  let seen = []
  const w = new FolderWatch([root], (p) => seen.push(p), undefined, true)
  const saw = async (p) => until('a change to ' + p, async () => seen.includes(p), 5000)
  assert.equal(w.sync([root, sub]), true)
  assert.equal(w.working, true)
  await sleep(300)
  writeFileSync(join(sub, 'x.mkv'), '1')
  await saw(join(sub, 'x.mkv'))
  mkdirSync(later)
  await saw(later)
  await sleep(1500)
  assert.equal(w.sync([root, sub, later]), true, 'a new folder')
  await sleep(300)
  writeFileSync(join(later, 'y.mkv'), '1')
  await saw(join(later, 'y.mkv'))
  // Replaced by another of the same name: watched afresh
  rmSync(later, { recursive: true })
  await sleep(300)
  mkdirSync(later)
  await sleep(1500)
  w.sync([root, sub, later])
  await sleep(300)
  seen = []
  writeFileSync(join(later, 'z.mkv'), '1')
  await saw(join(later, 'z.mkv'))
  assert.equal(w.sync([root]), false)
  w.close()
  rmSync(root, { recursive: true })
  assert.ok(matters('/m/The.Film.1999') && matters('/m/a.mkv') && matters('/m/poster.jpg'))
  assert.ok(!matters('/m/a.mkv.part') && !matters('/m/.DS_Store') && !matters('/m/a.srt'))
})

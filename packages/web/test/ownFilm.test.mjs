// Films, recordings and catch-up played by the Android TV app's own player (src/player/ownVideo.ts), with a pretend
// app: what it is told, how the page's video answers for it, and what happens when it can't play something.

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { load, page, wait } from './pretendPage.mjs'

const told = []
let hear = () => {}
const films = { video: ['h264', 'hevc'], audio: ['aac', 'ac3'], containers: ['mp4', 'mkv'], tallest: { h264: 1088 } }
window.broadcastrHost = { platform: 'android', version: '9', tv: true, memory: 1000, shows: ['h264'], films }
window.chrome = {
  webview: {
    postMessage: (word) => { if (word.startsWith('video:')) told.push(JSON.parse(word.slice(6))) },
    addEventListener: (_type, fn) => { hear = fn },
  },
}
Object.defineProperty(globalThis, 'getComputedStyle', { value: () => ({ getPropertyValue: () => '#000' }) })

const { player, playerStore, dueAt } = await load(`
  export { player } from './player/controller'
  export { playerStore } from './player/state'
  export { dueAt } from './player/ownCaptions'
`)
const v = player.video
after(() => setTimeout(() => process.exit(), 50))

const HOUR = 3600
let asked = []
let plan = {}
const opened = () => told.filter((w) => w.do === 'open').at(-1)
const until = async (fn) => { for (let i = 0; i < 80 && !fn(); i++) await wait(25); assert.ok(fn(), String(fn)) }
async function open (item, answer, opts = {}) {
  told.length = 0
  asked = []
  plan = answer
  page.answer = async (url, body) => {
    if (url === '/api/recordings') return []
    if (url !== '/api/play') return url.includes('/seekpoint') ? { t: 90 } : {}
    asked.push(body)
    return plan
  }
  await player.play(item, { here: true, ...opts })
  await until(opened)
}
const film = (id) => ({ kind: 'movie', movie: { id, title: id, sourceId: 's' } })
const direct = (id, more) => ({ type: 'direct', url: `/api/vod/movie/${id}/file`, duration: HOUR, ...more })
const sound = [{ index: 0, codec: 'aac', label: 'A' }, { index: 1, codec: 'ac3', label: 'B' }]
const says = (word) => hear({ data: 'video:' + JSON.stringify({ id: opened().id, ...word }) })
const state = (more) => says({
  stage: 'ready', time: 0, ahead: 20, at: 1000, w: 1280, h: 720, shown: 1, lost: 0, sought: 0, whole: HOUR, seeks: true,
  ...more,
})

test('the server is told what the app can play, and the film is opened where it was left', async () => {
  await open(film('one'), direct('one', { resume: 600, audioTracks: sound, audio: 1 }))
  assert.deepEqual(asked[0].caps.containers, ['mp4', 'mkv'])
  assert.equal(asked[0].caps.own, true)
  assert.equal(asked[0].caps.tallest.h264, 1088)
  const { path, start, sound: track, sounds } = opened()
  assert.match(path, /^\/api\/vod\/movie\/one\/file\?lane=/)
  assert.deepEqual([start, track, sounds], [600, 1, 2])
  assert.equal(v.src, '', 'the page reads nothing of it')
  assert.ok(Number.isNaN(v.duration))
  state({ time: 600, stage: 'buffering' })
  assert.equal(v.readyState, 0)
  state({ time: 600, first: true })
  assert.equal(v.duration, HOUR)
  assert.ok(!told.some((w) => w.do === 'seek'), 'it is there already')
  await wait(600)
  assert.equal(playerStore.get().status, 'playing')
  assert.ok(Math.abs(playerStore.get().position - 600) < 2)
})

test('a jump is on its way until the app is there', () => {
  player.seek(1200)
  const jump = told.at(-1)
  assert.deepEqual([jump.do, jump.to, jump.n], ['seek', 1200, 1])
  assert.equal(v.seeking, true)
  state({ time: 603 })
  assert.equal(v.currentTime, 1200, 'what it said before it heard of it')
  assert.equal(v.seeking, true)
  state({ time: 1200, sought: 1 })
  assert.equal(v.seeking, false)
  assert.equal(playerStore.get().status, 'playing')
})

test('the network gone is an error of the video, and it is asked for again from there', async () => {
  const { id } = opened()
  says({ error: 'timeout', format: false })
  assert.equal(playerStore.get().status, 'buffering')
  await until(() => opened().id !== id)
  assert.ok(Math.abs(opened().start - 1200) < 5, String(opened().start))
  assert.equal(asked.at(-1).caps.own, true)
})

test('its end is the end', async () => {
  state({ time: opened().start, first: true })
  await wait(50)
  state({ time: HOUR, ahead: 0, stage: 'ended' })
  assert.equal(v.ended, true)
  assert.equal(v.paused, true)
  await wait(50)
  assert.equal(playerStore.get().status, 'paused')
})

test('what it can not play goes to the page’s player, which says what that can', async () => {
  await open(film('odd'), direct('odd'))
  state({ time: 0, first: true })
  says({ error: 'no', format: true })
  await until(() => asked.length === 2)
  await until(() => v.src)
  assert.equal(asked[1].caps.own, undefined)
  assert.equal(told.filter((w) => w.do === 'open').length, 1)
  assert.equal(Object.hasOwn(v, 'play'), false)
})

test('a converted film comes from its beginning: a skip asks the server, not the app', async () => {
  const stream = { type: 'stream', url: '/api/vod/movie/two/stream?mode=remux', offset: 0, duration: HOUR, mode: 'remux' }
  await open(film('two'), stream)
  state({ whole: 0, seeks: false, first: true })
  const { id } = opened()
  player.seek(10)
  assert.ok(!told.some((w) => w.do === 'seek'))
  await until(() => opened().id !== id)
  assert.match(opened().path, /&t=\d+/)
})

test('a recording is read by its bytes, and is over at its end', async () => {
  const MB = 1024 * 1024
  await open({ kind: 'recording', recording: { id: 'r', title: 'r', started: 1 } },
    { type: 'recording', url: '/api/recordings/r/file', size: 188 * MB, duration: HOUR, inProgress: false, started: 1 })
  assert.deepEqual([opened().path, opened().offset, opened().film], ['/api/recordings/r/file', 0, undefined])
  state({ first: true })
  await wait(100)
  const { id } = opened()
  state({ stage: 'ended', at: 188 * MB })
  await wait(1200)
  assert.equal(opened().id, id, 'not begun again')
})

test('catch-up: what the server answered is what is said', async () => {
  const now = Date.now()
  const programme = { start: now - 7_200_000, stop: now - 3_600_000, title: 'p' }
  const item = { kind: 'catchup', channel: { id: 'c', name: 'c', sourceId: 's', catchupDays: 3 }, programme, from: programme.start }
  await open(item, { type: 'ts', url: '/api/proxy?u=x&lane=y' })
  assert.deepEqual([opened().path, opened().film, opened().start], ['/api/proxy?u=x&lane=y', true, 0])
  says({ error: 'HTTP 403', format: false, status: 403 })
  await until(() => playerStore.get().status === 'error')
})

test('closed, its picture is taken off the screen', async () => {
  await open(film('three'), direct('three'))
  state({ first: true })
  await wait(200)
  told.length = 0
  await player.stop()
  await wait(500)
  assert.deepEqual(told.map((w) => w.do).filter((w) => w !== 'behind'), ['pause', 'close', 'place'])
  assert.equal(told.at(-1).box, null)
})

test('the lines of a film’s subtitles that are due', () => {
  const lines = [[1, 3], [2, 4], [10, 12]].map(([startTime, endTime]) => ({ startTime, endTime }))
  assert.deepEqual(dueAt(lines, 2.5), [lines[0], lines[1]])
  assert.deepEqual(dueAt(lines, 3), [lines[1]])
  assert.deepEqual(dueAt(lines, 5), [])
  assert.deepEqual(dueAt(null, 5), [])
})

// A live channel played by the Android TV app's own player (src/player/ownVideo.ts and what is beside it), with a
// pretend app: what it is told, what the page makes of its answers, and when the page's own player gets the channel.

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { load, page, wait } from './pretendPage.mjs'

const told = []
let hear = () => {}
window.broadcastrHost = { platform: 'android', version: '9', tv: true, memory: 1000, shows: ['h264'] }
window.chrome = {
  webview: {
    postMessage: (word) => { if (word.startsWith('video:')) told.push(JSON.parse(word.slice(6))) },
    addEventListener: (_type, fn) => { hear = fn },
  },
}
define('getComputedStyle', () => ({ getPropertyValue: () => '#000000' }))
function define (name, value) { Object.defineProperty(globalThis, name, { value, configurable: true }) }

const { player, playerStore, chooseOwnPlayer, captionStore, whereNow, pictureIn } = await load(`
  export { player } from './player/controller'
  export { playerStore } from './player/state'
  export { chooseOwnPlayer } from './player/ownPlayer'
  export { captionStore } from './player/ownCaptions'
  export { whereNow, pictureIn } from './player/ownState'
`)
const v = player.video
after(() => setTimeout(() => process.exit(), 50))

const MB = 1024 * 1024
const tuner = (id) => ({
  id, channelId: id, profile: 'original', status: 'live', start: 0, total: 20 * MB, startTime: Date.now() - 20_000,
  lastDataAt: Date.now(), bitrate: 8e6, reconnects: 0, discontinuities: [], media: { videoCodec: 'h264' },
  index: Array.from({ length: 21 }, (_, i) => [Date.now() - 20_000 + i * 1000, i * MB]),
})
async function open (id) {
  told.length = 0
  page.answer = async (url) => (url === '/api/play'
    ? { type: 'tuner', tuner: tuner(id), viewer: 'v1', streamUrl: 'x' } : url.startsWith('/api/tuners/') ? tuner(id) : {})
  await player.play({ kind: 'live', channel: { id, name: id, sourceId: 's' } }, { here: true })
  for (let i = 0; i < 40 && !opened(); i++) await wait(25)
}
const opened = () => told.filter((w) => w.do === 'open').at(-1)
const says = (word) => hear({ data: 'video:' + JSON.stringify({ id: opened().id, ...word }) })
const state = (more) => says({ stage: 'ready', time: 0, ahead: 5, at: 1000, w: 1280, h: 720, shown: 1, lost: 0, ...more })

test('a channel is opened by the app, by its path and the byte it begins at', async () => {
  await open('one')
  const word = opened()
  assert.ok(word, 'it was told to')
  assert.match(word.path, /^\/api\/tuners\/one\/stream\?v=/)
  assert.ok(word.offset >= 0 && word.offset <= 20 * MB)
})

test('the video answers for it', async () => {
  state({ first: true })
  for (let i = 0; i < 80 && v.paused; i++) { state(); await wait(25) }
  assert.equal(v.paused, false)
  assert.ok(told.some((w) => w.do === 'play'))
  assert.equal(v.videoWidth, 1280)
  assert.equal(v.readyState, 4)
  state({ time: 7, ahead: 3 })
  assert.ok(Math.abs(v.currentTime - 7) < 0.1)
  assert.ok(Math.abs(v.buffered.end(0) - 10) < 0.1)
  await wait(600)
  assert.equal(playerStore.get().status, 'playing')
  player.togglePlay()
  assert.equal(told.at(-1).do, 'pause')
  player.togglePlay()
})

test('what the captions say is passed on, and gone with the channel', () => {
  says({ caption: 'HELLO\nTHERE' })
  assert.equal(captionStore.get().text, 'HELLO\nTHERE')
})

test('the end of a stream is the beginning of the next, at that byte', async () => {
  const was = opened().id
  state({ stage: 'ended', at: 5 * MB })
  for (let i = 0; i < 40 && opened().id === was; i++) await wait(25)
  assert.notEqual(opened().id, was)
  assert.equal(opened().offset, 5 * MB)
  assert.ok(told.some((w) => w.do === 'close' && w.id === was))
})

test('a channel it can not play goes to the page’s player, which has the video again', async () => {
  const { id } = opened()
  says({ error: 'no', format: true })
  await wait(100)
  assert.equal(opened().id, id, 'not asked again')
  assert.ok(told.some((w) => w.do === 'close' && w.id === id))
  assert.equal(Object.hasOwn(v, 'play'), false)
  assert.equal(captionStore.get().text, '')
})

test('the next channel is the app’s again, unless it was turned off here', async () => {
  await open('two')
  assert.ok(opened())
  chooseOwnPlayer(false)
  await open('three')
  assert.equal(opened(), undefined)
  chooseOwnPlayer(true)
})

test('between two words from it the clock goes on, but never past what is in hand', () => {
  const s = { stage: 'ready', time: 10, ahead: 2, heard: 1000, running: true, rate: 1 }
  assert.equal(whereNow(s, 1250), 10.25)
  assert.equal(whereNow({ ...s, running: false }, 1250), 10)
  assert.equal(whereNow({ ...s, ahead: 0.1 }, 1900), 10.1)
  assert.equal(whereNow(s, 60_000), 11, 'and not for long when nothing more is heard')
})

test('the picture is as large as fits, in the middle', () => {
  const box = { x: 100, y: 0, w: 1600, h: 900 }
  assert.deepEqual(pictureIn(box, { w: 1280, h: 720 }, false), box)
  assert.deepEqual(pictureIn(box, { w: 1200, h: 900 }, false), { x: 300, y: 0, w: 1200, h: 900 })
  assert.deepEqual(pictureIn(box, { w: 1200, h: 900 }, true), box)
})

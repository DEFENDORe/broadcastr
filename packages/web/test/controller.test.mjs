// The player itself (src/player/controller.ts) with a pretend video: what is left when something is stopped, skipped
// in, refused by the browser, or picked while a PIN is asked for.

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { load, page, wait } from './pretendPage.mjs'

const { player, playerStore, osdStore, askPin, hush, wirePip, pipStore, closeVideo } = await load(`
  export { player, closeVideo } from './player/controller'
  export { playerStore } from './player/state'
  export { osdStore } from './player/note'
  export { askPin } from './ui/PinPrompt'
  export { hush } from './app/togetherStore'
  export { wirePip, pipStore } from './player/pip'
`)
const v = player.video
// (the player looks at its video twice a second for as long as the page is open)
after(() => setTimeout(() => process.exit(), 50))

const HOUR = 3_600_000
const now = Date.now()
const channel = { id: 'c1', name: 'One', sourceId: 's', archiveDays: 7 }
const programme = { epgKey: '', start: now - 5 * HOUR, stop: now - 3 * HOUR, title: 'Past' }
const film = (id) => ({ kind: 'movie', movie: { id, name: id } })
const plays = (plan) => { page.answer = async (url) => (url === '/api/play' ? plan : {}) }
const showsAt = async (at) => {
  Object.assign(v, { readyState: 4, currentTime: at, ranges: [[at - 20, at + 40]] })
  v.dispatchEvent(new Event('playing'))
  await wait(550)
}
const fromTheArchive = async () => {
  plays({ type: 'ts', url: '/api/proxy?x' })
  await player.play({ kind: 'catchup', channel, programme, from: programme.start }, { here: true })
  await wait(20)
  await showsAt(2400)
}

test('a programme that is stopped goes on from where it was', async () => {
  await fromTheArchive()
  player.onStoppedEvent({ kind: 'catchup', sourceId: 's', by: 'A recording', why: 'It was needed.' })
  await wait(550)
  assert.equal(playerStore.get().status, 'error')
  assert.equal(playerStore.get().position, 2400, 'the bar stays where it was')
  player.tryAgain()
  assert.equal(playerStore.get().item.from, programme.start + 40 * 60_000)
})

test('a film that is stopped does too', async () => {
  plays({ type: 'direct', url: '/film', duration: 7000 })
  await player.play(film('stopped'), { here: true })
  v.readyState = 1
  v.dispatchEvent(new Event('loadedmetadata'))
  await showsAt(3000)
  player.stoppedByAdmin('Stopped.')
  let asked
  page.answer = async (url, body) => { if (url === '/api/play') asked = body; return { type: 'direct', url: '/film' } }
  player.tryAgain()
  assert.equal(playerStore.get().position, 3000)
  await wait(20)
  assert.equal(asked.id, 'stopped')
})

test('a skip that has to ask for the programme again says how far it went, and which way', async () => {
  await fromTheArchive()
  player.skip(-60)
  assert.deepEqual([osdStore.get().text, osdStore.get().kind], ['−1:00', 'back'])
  player.skip(-60)
  assert.equal(osdStore.get().text, '−2:00', 'the first press still counts')
  await wait(500)
})

test('sound comes back with the first click, when the browser had wanted one', async () => {
  plays({ type: 'direct', url: '/film', duration: 7000 })
  page.quietOnly = true
  await player.play(film('quiet'), { here: true })
  await wait(20)
  assert.equal(v.muted, true, 'it plays without')
  navigator.userActivation.hasBeenActive = false
  window.dispatchEvent(new Event('click'))
  assert.equal(v.muted, true, 'a click that is none to the browser would stop the video')
  navigator.userActivation.hasBeenActive = true
  window.dispatchEvent(new Event('click'))
  assert.equal(v.muted, false)
  page.quietOnly = false
})

test('what is silent on purpose stays silent', async () => {
  // Somebody's own mute
  player.setMuted(true)
  await player.play(film('muted'), { here: true })
  window.dispatchEvent(new Event('keydown'))
  assert.equal(v.muted, true)
  player.setMuted(false)
  // Keeping in step with another device that has the sound, on a page nobody had clicked on
  page.quietOnly = true
  await player.play(film('beside'), { here: true })
  await wait(20)
  hush(true)
  window.dispatchEvent(new Event('click'))
  assert.equal(v.muted, true, 'the other device has the sound')
  hush(false)
  assert.equal(v.muted, false, 'and it was never muted by anybody')
  page.quietOnly = false
})

test('the prompt for a PIN goes with the channel it was for', async () => {
  let asked = 0
  page.answer = async (url, body) => {
    if (url !== '/api/play') return {}
    asked++
    return body.id === 'locked' ? { status: 423, error: 'Locked', code: 'locked' } : { type: 'direct', url: '/film' }
  }
  const first = player.play({ kind: 'live', channel: { id: 'locked', name: 'L', sourceId: 's' } }, { here: true })
  await wait(20)
  await player.play(film('next'), { here: true })
  await first
  assert.equal(asked, 2, 'the locked one is not asked for again')
  assert.equal(playerStore.get().error, null)
  const over = new AbortController()
  const answer = askPin('Locked', async () => {}, undefined, over.signal)
  over.abort()
  assert.equal(await answer, false)
})

test('from a channel that is not in the list, down begins at its top and up at its end', async () => {
  const lineup = ['a', 'b', 'c'].map((id) => ({ id, name: id, sourceId: 's' }))
  page.answer = async () => ({ status: 500, error: 'no' })
  for (const [dir, id] of [[1, 'a'], [-1, 'c']]) {
    await player.play({ kind: 'live', channel }, { here: true, lineup })
    player.channelStep(dir)
    assert.equal(playerStore.get().item.channel.id, id)
  }
})

test('closing the video closes its floating window, but not between two things', async () => {
  wirePip()
  plays({ type: 'direct', url: '/film' })
  await player.play(film('one'), { here: true })
  document.pictureInPictureElement = v
  v.dispatchEvent(new Event('enterpictureinpicture'))
  assert.equal(pipStore.get().on, true)
  void player.stop()
  await wait(300)
  await player.play(film('two'), { here: true })
  await wait(1600)
  assert.equal(document.pictureInPictureElement, v, 'the next thing was on its way')
  closeVideo()
  await wait(1600)
  assert.equal(document.pictureInPictureElement, null)
})

test('an episode goes on to the next by itself only where that is wanted', async () => {
  const show = { id: 's1', name: 'Show' }
  const eps = [1, 2, 3].map((n) => ({ id: 'e' + n, season: 1, episode: n, title: 'Part ' + n }))
  page.answer = async (url) =>
    url === '/api/play' ? { type: 'direct', url: '/film', duration: 100 } : url.includes('/episodes') ? eps : {}
  const at = () => playerStore.get().item.episode.id
  await player.play({ kind: 'episode', episode: eps[0], series: show }, { here: true })
  const over = async () => {
    await wait(20)
    v.duration = 100
    v.dispatchEvent(new Event('loadedmetadata'))
    await showsAt(99.5)
    v.dispatchEvent(new Event('ended'))
    await wait(30)
  }
  const asked = []
  player.mayGoOn = async (name) => { asked.push(name); return false }
  await over()
  assert.equal(at(), 'e1', 'not wanted')
  assert.deepEqual(asked, ['S1E2 Part 2'])
  player.finish()
  await wait(30)
  assert.equal(at(), 'e2', 'whoever skips the credits wants the next one')
  assert.equal(asked.length, 1)
  player.mayGoOn = async () => true
  await over()
  assert.equal(at(), 'e3')
})

// What plays after an episode (src/player/goesOnSums.ts), how fast (speedSums.ts), what is kept for each title
// (perThing.ts), and moving subtitles (subTiming.ts).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './pretendPage.mjs'

const { whatNow, nextRate, tooFast, PerThing, moveLines, keepSubDelay, subDelayOf, delayName } = await load(`
  export { whatNow } from './player/goesOnSums'
  export { nextRate, tooFast } from './player/speedSums'
  export { PerThing } from './player/perThing'
  export { moveLines, keepSubDelay, subDelayOf, delayName } from './player/subTiming'
`)

test('the next episode begins by itself, until it seems that nobody is there', () => {
  assert.equal(whatNow('next', 99), 'next')
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => whatNow('check', n)), ['next', 'next', 'next', 'there', 'there'])
  assert.equal(whatNow('ask', 0), 'ask')
  assert.equal(whatNow('stop', 0), 'stop')
})

const episode = (id, show) => ({ kind: 'episode', episode: { id }, series: { id: show } })
test('a speed stays for the show it was chosen for, and for nothing else', () => {
  assert.equal(nextRate(1.5, episode('a', 's'), episode('b', 's')), 1.5)
  assert.equal(nextRate(1.5, episode('a', 's'), episode('a', 's')), 1.5, 'asked for again after a skip')
  assert.equal(nextRate(1.5, episode('a', 's'), episode('c', 'other')), 1)
  assert.equal(nextRate(1.5, episode('a', 's'), { kind: 'live', channel: { id: 'c' } }), 1)
  assert.equal(nextRate(1.5, episode('a', 's'), null), 1)
})
test('running dry once is bad luck, twice in a minute is too fast', () => {
  assert.ok(!tooFast([1000]))
  assert.ok(!tooFast([1000, 90_000]))
  assert.ok(tooFast([1000, 90_000, 110_000]))
})

test('what is set for a title is kept, for the last so many, and rubbish in the store is no matter', () => {
  localStorage.setItem('t', '[["a",1],["b","x"],7,["c",3]]')
  const kept = new PerThing('t', 2, (v) => typeof v === 'number')
  assert.deepEqual([kept.get('a'), kept.get('b'), kept.get('c')], [1, undefined, 3])
  kept.set('d', 4)
  assert.deepEqual([kept.get('a'), kept.get('c'), kept.get('d')], [undefined, 3, 4])
  kept.set('d', undefined)
  assert.equal(localStorage.getItem('t'), '[["c",3]]')
  localStorage.setItem('u', '{"not":"a list"}')
  assert.equal(new PerThing('u', 2, () => true).get('a'), undefined)
})

test('subtitles are moved by what was set, however often they are looked at', () => {
  const track = { cues: null }
  moveLines(track, 1)
  track.cues = [{ startTime: 10, endTime: 12 }, { startTime: 20, endTime: 21 }]
  moveLines(track, 1)
  moveLines(track, 1)
  assert.deepEqual(track.cues.map((c) => c.startTime), [11, 21], 'turned on later, they are moved then')
  moveLines(track, -0.5)
  assert.deepEqual(track.cues.map((c) => [c.startTime, c.endTime]), [[9.5, 11.5], [19.5, 20.5]])
})
test('each title has its own timing', () => {
  keepSubDelay('film', 0.75)
  assert.equal(subDelayOf('other'), 0)
  assert.equal(subDelayOf('film'), 0.75)
  keepSubDelay('film', 900)
  assert.equal(subDelayOf('film'), 60)
  assert.deepEqual([0, 1, -0.25].map(delayName), ['As in the file', '1.0 s later', '0.25 s earlier'])
})

const { byShow, nextRecording } = await load(`export { byShow, nextRecording } from '@broadcastr/core/lib/recordings'`)
const made = (id, title, day, more = {}) => ({
  id, title, started: day * 86_400_000, programmeStart: day * 86_400_000, status: 'done', scheduleId: 's' + id, ...more,
})
const seen = { progress: { position: 995, duration: 1000 } }

test('recordings of one show are together, and Play on it goes on with the right one', () => {
  const [news, film] = byShow([
    made('3', 'News', 3), made('x', 'Film', 2), made('2', 'news ', 2), made('1', 'News', 1, seen),
  ])
  assert.deepEqual([news.count, news.unseen, news.next.id], [3, 2, '2'], 'the oldest that was not seen')
  assert.deepEqual(news.recs.map((r) => r.id), ['3', '2', '1'], 'in the order they were in')
  assert.equal(film.count, 1)
  const begun = { progress: { position: 300, duration: 1000 } }
  assert.equal(byShow([made('2', 'News', 2, begun), made('1', 'News', 1)])[0].next.id, '2', 'what is begun goes first')
  assert.equal(byShow([made('2', 'News', 2, seen), made('1', 'News', 1, seen)])[0].next.id, '2')
  const parts = byShow([made('b', 'Match', 1, { scheduleId: 'm' }), made('a', 'Match', 1, { scheduleId: 'm' })])[0]
  assert.equal(parts.count, 1, 'two files of one showing are one recording')
})
test('after a recording comes the next of its show that was not seen', () => {
  const all = [
    made('4', 'News', 4), made('3', 'News', 3, { status: 'recording' }), made('2', 'News', 2, seen), made('1', 'News', 1),
    made('0', 'News', 0), made('f', 'Film', 5),
  ]
  assert.equal(nextRecording(all, all[3]).id, '4')
  assert.equal(nextRecording(all, all[0]), undefined, 'not back to an older one')
  assert.equal(nextRecording(all, all[5]), undefined)
})

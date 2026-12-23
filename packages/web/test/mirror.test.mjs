// Watching a channel together, start to end: two pretend devices (twoPlayers.mjs) go through what people do, in
// an order the dice decide, and each time they have to be in step again soon, and stay so.

import test from 'node:test'
import assert from 'node:assert/strict'
import { world } from './twoPlayers.mjs'

const NEAR = 0.15
const pause = async (w, d) => { d.pause(); await w.run(1000 + w.roll() * 9000); d.play() }
const DOES = {
  'another channel': (w) => w.tv.channel('b' + w.roll()),
  'four channels in a row': async (w) => {
    for (let i = 0; i < 4; i++) { w.tv.channel('c' + w.roll()); await w.run(300 + w.roll() * 2500) }
  },
  'a pause': (w) => pause(w, w.tv),
  'a pause on the other': (w) => pause(w, w.other),
  // (it stands still for the other one to get there, or was paused by the phone itself: play means play, for both)
  'play, pressed again and again on the other': async (w) => {
    for (let i = 0; i < 3; i++) { w.other.play(); await w.run(200 + w.roll() * 1500) }
  },
  'ten seconds back': (w) => w.tv.skip(-10),
  'ten seconds back on the other': (w) => w.other.skip(-10),
  'half a minute on': (w) => w.tv.skip(30),
  live: (w) => w.tv.live(),
  'a stall': (w) => w.tv.stall(500 + w.roll() * 4000),
  'a stall on the other': (w) => w.other.stall(500 + w.roll() * 4000),
  'a lost connection': (w) => w.other.connect(),
}

for (const [name, kind] of Object.entries({
  'two computers': { phone: false },
  'a phone with a computer': { phone: true },
  'a computer with a phone': { phone: false, leaderPhone: true },
  'two phones': { phone: true, leaderPhone: true },
})) {
  test(`in step on a channel: ${name}`, async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const w = world({ seed, ...kind })
      w.tv.channel('a')
      await w.run(4000 + w.roll() * 20_000)
      void w.other.page.follow({ id: 'tv', name: 'tv' })
      const names = Object.keys(DOES)
      let what = 'begun'
      for (let i = 0; i < 7; i++) {
        const took = await w.settle(NEAR)
        assert.ok(took < 40_000, `${name}, ${seed}: never in step after ${what} (${w.off()} s apart)`)
        let out = 0
        await w.run(6000, () => { if (!(Math.abs(w.off()) <= NEAR)) out++ })
        assert.equal(out, 0, `${name}, ${seed}: out of step again after ${what}`)
        assert.ok(w.other.page.togetherStore.get().with, `${name}, ${seed}: it ended after ${what}`)
        what = names[Math.floor(w.roll() * names.length)]
        await DOES[what](w)
      }
      w.close()
    }
  })
}

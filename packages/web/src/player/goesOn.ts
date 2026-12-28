// What happens when an episode is over: the next one, by itself or once somebody has said so. Left alone, a show
// plays all night to somebody asleep, and has the provider's one stream meanwhile.

import { settingsStore } from '../app/state'
import { askWhich } from '../ui/Question'
import { closeVideo, player } from './controller'
import { whatNow } from './goesOnSums'

/** Without an answer the video is closed after this (ms) */
const WAITS = 2 * 60_000

/** Episodes that began by themselves since anybody last touched anything */
let alone = 0
const touched = () => { alone = 0 }

/** A press on a phone that is this device's remote counts as well: it says so itself (app/driven.ts) */
export const somebodyThere = touched

export function wireGoesOn () {
  const kinds = ['keydown', 'pointerdown', 'wheel'] as const
  for (const k of kinds) window.addEventListener(k, touched, { capture: true, passive: true })
  player.mayGoOn = async (name) => {
    const what = whatNow(settingsStore.get().afterEpisode, alone)
    if (what === 'next') { alone++; return true }
    if (what === 'stop') return false
    const { item } = player.now
    const yes = await askWhich({
      title: what === 'there' ? 'Still watching?' : 'Play the next episode?',
      body: `Next: ${name}`,
      answers: [
        { value: true, icon: 'play', label: what === 'there' ? 'Yes, go on' : 'Play it' },
        { value: false, icon: 'close', label: 'No, that was it' },
      ],
      until: Date.now() + WAITS,
    })
    // (something else was started meanwhile: that is what they want)
    if (player.now.item !== item) return false
    if (!yes) closeVideo()
    alone = 0
    return !!yes
  }
}

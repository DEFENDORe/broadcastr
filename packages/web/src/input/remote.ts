// A TV's remote, in a TV app that hands its buttons to the page (the Android TV app: see the
// 'key:' messages in shell/shell.ts). Each button becomes a controller button (remoteKeys.ts) and
// goes the controller's way from there (input/gamepad.ts), so everything a controller does works
// the same; only the buttons a remote lacks need other ways, and the hints say which.
//
// The shell sends only when a button goes down and when it comes up: holding is timed here, as it
// is for a controller, so a held arrow feels the same on every remote.

import { HOLD_AFTER, holdEvery } from './feel'
import { OK_HOLD, REPEATS, okFor, readKey, remoteButton } from './remoteKeys'

export interface Hands {
  /** Does what a controller button does; returns the key it was sent as */
  press: (button: string, repeat?: boolean) => string
  /** Lets go of the key `press` returned */
  release: (key: string) => void
  /** Is something of the system's own in front, so the press isn't ours? */
  notOurs: () => boolean
}

/** A button held longer than this was let go of without our hearing it (the app was left meanwhile) */
const LOST = 15_000

export function installRemote (hands: Hands, listen: (fn: (message: string) => void) => void) {
  const held = new Map<string, { key: string, timer?: ReturnType<typeof setTimeout>, since: number, done?: boolean }>()
  // (the frame is there with nothing in it too, saying what to do)
  const playing = () => {
    const frame = document.querySelector('.player-frame')
    return !!frame && !frame.querySelector('.player-empty')
  }

  const letGo = (name: string) => {
    const h = held.get(name)
    if (!h) return
    held.delete(name)
    clearTimeout(h.timer)
    if (h.key) hands.release(h.key)
  }

  const down = (name: string) => {
    if (held.has(name)) return
    const since = performance.now()
    if (name === 'ok') {
      // Not known yet: OK when it is let go of soon, "hold OK" once it has been down a while
      const h: { key: string, since: number, timer?: ReturnType<typeof setTimeout>, done?: boolean } = {
        key: '',
        since,
      }
      h.timer = setTimeout(() => {
        h.done = true
        hands.release(hands.press(okFor(OK_HOLD)))
      }, OK_HOLD)
      held.set(name, h)
      return
    }
    const button = remoteButton(name, playing())
    if (!button) return
    const h: { key: string, since: number, timer?: ReturnType<typeof setTimeout> } = { key: hands.press(button), since }
    held.set(name, h)
    if (!REPEATS.has(button)) return
    // Held: a pause, then steps that come quicker the longer it is held (input/feel.ts)
    const again = (wait: number) => {
      h.timer = setTimeout(() => {
        const time = performance.now() - since
        if (time > LOST || hands.notOurs()) { letGo(name); return }
        h.key = hands.press(button, true)
        again(holdEvery(time))
      }, wait)
    }
    again(HOLD_AFTER)
  }

  const up = (name: string) => {
    const h = held.get(name)
    if (name === 'ok' && h && !h.done) {
      held.delete(name)
      clearTimeout(h.timer)
      hands.release(hands.press(okFor(performance.now() - h.since)))
      return
    }
    letGo(name)
  }

  listen((message) => {
    if (message === 'away' || message === 'gone') { for (const name of [...held.keys()]) letGo(name); return }
    const key = readKey(message)
    if (!key) return
    if (key.down && hands.notOurs()) return
    if (key.down) down(key.name)
    else up(key.name)
  })
}

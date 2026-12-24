// Game controller support (Xbox / PlayStation / generic "standard" mapping).
//
// Buttons become keyboard events on the focused element, so everything that works with
// the keyboard works with a controller.
//
//   D-pad / left stick → arrows      A / ✕ → Enter       B / ○ → Back (Escape)
//
// With the TV layout (input/couch.ts), which is what a controller normally brings up:
//
//                     browsing                                in the full-screen player
//   X / □             what you can do with this (i)           what you can do with this (i)
//   Y / △             search                                  play / pause
//   LB / RB           previous / next group, category, tab    channel up / down
//                     (the first press only shows the groups)
//   LT / RT           a page up / down the list               rewind / fast-forward
//   Menu              whole screen on / off (a TV app: as X)  playback options (o)
//   View              the guide: back to now                  carry on in the small player
//                     elsewhere: what is playing, full screen
//                     held, anywhere: close what is playing
//   Right stick       -                                       volume, rewind / fast-forward
//   Right stick in    -                                       the last channel
//
// With it turned off in Settings, the buttons keep to the ordinary layout: Y is play / pause,
// LB / RB hop between the panes, Menu is full screen.
//
// A TV's remote (the Android TV app) arrives as the shell's messages and is made into these
// buttons by input/remote.ts: OK is A, holding OK is X, Back is B. So is a phone used as the remote
// (input/distant.ts).
//
// Inside a console's own app (the Xbox app) a press may arrive another way as well: as one of
// Windows' "gamepad" keys, as an ordinary arrow / Enter / Escape key, or as the shell's Back
// message. Which of those a given console uses is not something to rely on, so all are accepted
// and a press that turns up twice within a moment is acted on once (see `first`).
//
// A browser only acts on real key presses (a made-up Enter doesn't click a button), so what it
// would have done for the key is done here: Enter presses the focused control (a drop-down opens
// as a list to pick from, see picker.ts), left/right move a slider.

import { toast } from '../app/state'
import { createStore } from '../lib/store'
import { inFront, justReturned, listening, onShellMessage, shell } from '../shell/shell'
import { useEffect, useRef } from 'react'
import { usingController } from './mode'
import { installRemote } from './remote'
import { onDistantKey } from './distant'
import { isCouch } from './couch'
import { bumpCount, pressed } from './highlight'
import { feedback, inHand, prepareSound } from './feedback'
import { hopSection } from './spatial'
import { askForFocus, followFocus } from './focusEvents'
import { FRAME_COUNTS, HOLD_AFTER, STICK_HOLD_AFTER, holdEvery, stickReader } from './feel'
import { openPicker, openTimes } from './picker'
import { isTextBox, openKeyboard, write } from './keyboard'
import { fullPlayerOnTop } from '../player/fullscreen'

const MAP: Record<number, string> = {
  0: 'Enter', 1: 'Escape', 2: 'i', 3: 'Y',
  4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT',
  8: 'Home', 9: 'Menu', 11: 'LastChannel',
  12: 'ArrowUp', 13: 'ArrowDown', 14: 'ArrowLeft', 15: 'ArrowRight',
}

/**
 * The keys Windows sends for a controller (its "gamepad" virtual keys), as the buttons above.
 * A WebView on a console may deliver these in place of, or as well as, the Gamepad API.
 */
const HOST_KEYS: Record<number, string> = {
  195: 'Enter', 196: 'Escape', 197: 'i', 198: 'Y',
  199: 'RB', 200: 'LB', 201: 'LT', 202: 'RT',
  203: 'ArrowUp', 204: 'ArrowDown', 205: 'ArrowLeft', 206: 'ArrowRight',
  207: 'Menu', 208: 'Home', 210: 'LastChannel',
  // left stick, then right stick
  211: 'ArrowUp', 212: 'ArrowDown', 213: 'ArrowRight', 214: 'ArrowLeft',
  215: '+', 216: '-', 217: 'MediaFastForward', 218: 'MediaRewind',
}
/** Ordinary keys a console may send for the D-pad, A and B */
const PLAIN_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape'])

const LABELS: Record<string, string> = {
  Enter: 'A',
  Escape: 'B',
  i: 'X',
  Home: 'View',
  LastChannel: 'Right stick',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  '+': 'Right stick up',
  '-': 'Right stick down',
  MediaRewind: 'Right stick left',
  MediaFastForward: 'Right stick right',
}

/** The last button press and the way it arrived, shown in Settings → Keyboard & controller */
export const lastInput = createStore({ text: '' })

type Route = 'pad' | 'host' | 'remote'
const ROUTES: Record<Route, string> = {
  pad: 'read from the controller',
  host: 'sent by this device',
  remote: 'from the remote',
}
function note (button: string, route: Route) {
  lastInput.set({ text: `${LABELS[button] ?? button} (${ROUTES[route]})` })
}

/** A press that arrives by both routes within this long is one press */
const DOUBLE_MS = 150
const lastFrom = new Map<string, { at: number, from: Route }>()
/** False for the second arrival of a press that already came the other way */
function first (button: string, from: Route) {
  const now = performance.now()
  const was = lastFrom.get(button)
  if (was && was.from !== from && now - was.at < DOUBLE_MS) return false
  lastFrom.set(button, { at: now, from })
  return true
}

// A held trigger pages more slowly than a held arrow steps: a page is a lot to take in
const PAGE_RATE = 190

/**
 * The key a shoulder button or trigger stands for right now. It depends on where you are: the
 * full-screen player has no lists to page or panes to hop between, so there they are channel up /
 * down and rewind / fast-forward.
 */
function keyFor (button: string): string {
  const full = inPlayer()
  const couch = isCouch()
  switch (button) {
    case 'LB': return 'PageUp'
    case 'RB': return 'PageDown'
    case 'LT': return full && !overPicture() ? 'MediaRewind' : 'PageUp'
    case 'RT': return full && !overPicture() ? 'MediaFastForward' : 'PageDown'
    case 'Y': return couch && !full ? 'BrowserSearch' : 'MediaPlayPause'
    case 'Menu': return !couch ? 'f' : full ? 'o' : shell?.tv ? 'ContextMenu' : 'ZoomToggle'
    case 'Home': return couch && document.querySelector('.player-frame') ? 'VideoButton' : 'Home'
    default: return button
  }
}
// (not while a dialog or the on-screen keyboard is in front of it: channel up and down changed the channel behind a
// PIN that was being asked for)
const inPlayer = fullPlayerOnTop
/** The list of channels over the picture has pages (player/ChannelsPanel.tsx) */
const overPicture = () => !!document.querySelector('.chp')

// ---- LB / RB on a page that has something to step through (groups, categories, sections, tabs)
const steppers: ((by: -1 | 1) => void)[] = []
/** While the component is on screen, LB / RB in the TV layout step its list: the previous or next group, say */
export function useShoulders (step: (by: -1 | 1) => void) {
  const latest = useRef(step)
  latest.current = step
  useEffect(() => {
    const fn = (by: -1 | 1) => latest.current(by)
    steppers.push(fn)
    return () => { steppers.splice(steppers.indexOf(fn), 1) }
  }, [])
}

export function installGamepad () {
  const held = new Map<string, { time: number, last: number, key: string, after: number }>()
  let running = false

  /** Was the last thing heard the end of a list? Held against it, it says so once */
  let atEdge = false
  /** The sound and touch that go with a press. `from`: the bumps before it. `taken`: did anything come of it? */
  const answer = (button: string, repeat: boolean, from: number, taken: boolean, silent: boolean) => {
    const held = repeat
    if (bumpCount() !== from) {
      if (!repeat || !atEdge) feedback('edge', { silent })
      atEdge = true
      return
    }
    atEdge = false
    if (!taken) return
    if (button === 'Escape') feedback('back', { silent })
    else if (button === 'Enter') feedback(document.querySelector('.osk') ? 'move' : 'select', { silent })
    else if (button === 'i' || button === 'Y' || button === 'Menu') feedback('select', { silent })
    else if (/^(Arrow|LB|RB|LT|RT|Home)/.test(button)) feedback('move', { held, silent })
  }

  const press = (button: string, repeat = false) => {
    const from = bumpCount()
    // (nothing is heard over what is being watched)
    const silent = inPlayer()
    const { key, taken } = act(button, repeat)
    answer(button, repeat, from, taken, silent)
    return key
  }
  /** Does what the button stands for. Returns the key it was sent as, and whether anything took it */
  const act = (button: string, repeat: boolean) => {
    // The shoulder buttons hop between panes, except in the full-screen player (channel up / down)
    const bumper = button === 'LB' || button === 'RB'
    if (bumper && !repeat && !inPlayer()) {
      const back = button === 'LB'
      const stepper = isCouch() && !document.querySelector('[data-nav-scope]')
        ? steppers[steppers.length - 1]
        : undefined
      if (stepper) { stepper(back ? -1 : 1); return { key: button, taken: true } }
      if (hopSection(back)) return { key: button, taken: true }
    }
    const key = keyFor(button)
    if (button === 'Enter' && !repeat) pressed()
    return { key, taken: send(key, repeat) }
  }
  const send = (key: string, repeat: boolean): boolean => {
    const target = (document.activeElement as HTMLElement) || document.body
    // OK on a box is how its keyboard opens. The box itself is not told of an Enter: where Enter saves or
    // searches, a guide was saved with the typo somebody had come back to put right.
    if (key === 'Enter' && isTextBox(target)) {
      if (!repeat) openKeyboard(target)
      return true
    }
    // false: something in the app took the key
    if (!target.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }))) {
      return true
    }
    const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
    if (key === 'Enter') {
      if (target instanceof HTMLSelectElement) openPicker(target)
      else if (isTextBox(target)) openKeyboard(target)
      else if (target instanceof HTMLInputElement && target.type === 'time') {
        openTimes(target, (time) => write(target, time))
      } else if (target.matches('button, a[href], summary, [role="button"], input')) target.click()
      else return false
      return true
    } else if (step && target instanceof HTMLInputElement && target.type === 'range') {
      if (step > 0) target.stepUp(); else target.stepDown()
      target.dispatchEvent(new Event('input', { bubbles: true }))
      target.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }
    return false
  }
  const release = (key: string) => {
    const target = (document.activeElement as HTMLElement) || document.body
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
  }

  // ---- Presses the device itself sends (a console's own app; an ordinary browser sends none)
  // Once the controller has been read directly, that is the one to go by: a device also repeats a
  // held button at a pace of its own, and the two together would run away
  let direct = false
  // The guide is open over a console's app, or the press that closed it is still arriving
  const notOurs = () => !inFront() || justReturned()
  const hostHeld = new Map<number, string>()
  // When the stick or the D-pad was last seen off its rest. A device makes arrow keys of the stick
  // too, at a point of its own on the way: too early or late to be known for the same push by
  // `first`, and then one push went two steps. While we see it move, its keys are ours already.
  let steering = -Infinity
  const STEERED = 300
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return
    const button = HOST_KEYS[e.keyCode]
    if (notOurs() && (button || (shell?.tv && PLAIN_KEYS.has(e.key)))) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    if (!button) {
      // An arrow, Enter or Escape that the controller already delivered: once is enough
      const ours = e.key.startsWith('Arrow') && performance.now() - steering < STEERED
      if (PLAIN_KEYS.has(e.key) && (ours || held.has(e.key) || !first(e.key, 'host'))) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
    if (direct || !first(button, 'host')) return
    usingController()
    note(button, 'host')
    hostHeld.set(e.keyCode, press(button, e.repeat))
  }, true)
  window.addEventListener('keyup', (e) => {
    if (!e.isTrusted || !HOST_KEYS[e.keyCode]) return
    e.preventDefault()
    e.stopImmediatePropagation()
    const key = hostHeld.get(e.keyCode)
    hostHeld.delete(e.keyCode)
    if (key) release(key)
  }, true)
  // The shell's Back button (the console's B, when it is the system that sees it)
  onShellMessage((message) => {
    const read = lastFrom.get('Escape')
    const same = read?.from === 'pad' && performance.now() - read.at < 1000
    if (message !== 'back' || notOurs() || same || !first('Escape', 'host')) return
    // (on Android it is the remote's Back; a controller's B that the page didn't read comes as it too)
    const remote = shell?.platform === 'android'
    usingController(remote)
    note(remote ? 'Back' : 'Escape', remote ? 'remote' : 'host')
    release(press('Escape'))
    heard()
  })
  /** After a press that didn't come from reading the controller (whose loop does this every frame) */
  const heard = () => {
    // (a page without the system's focus hears nothing of where its focus went: see
    // focusEvents.ts. What a press opens can take the focus a moment later.)
    followFocus()
    setTimeout(followFocus, 80)
  }
  // A TV's remote, button by button
  installRemote({
    press: (button, repeat = false) => {
      usingController(true)
      askForFocus()
      note(button === 'Enter' ? 'OK' : button === 'i' ? 'Hold OK' : button, 'remote')
      const key = press(button, repeat)
      heard()
      return key
    },
    release,
    notOurs,
  }, (fn) => { onShellMessage(fn); onDistantKey(fn) })
  onDistantKey((message) => {
    if (message !== 'back' || notOurs()) return
    usingController(true)
    note('Back', 'remote')
    release(press('Escape'))
    heard()
  })

  if (!('getGamepads' in navigator)) return

  /** A press read from the controller: acted on unless the device already sent the same one */
  const fromPad = (button: string, repeat = false) => {
    const fresh = first(button, 'pad')
    direct = true
    if (!fresh) return keyFor(button)
    note(button, 'pad')
    return press(button, repeat)
  }
  let readStick = stickReader()
  let before = 0
  /** Let go of everything: the controller went away, or is being used for something else */
  const letGo = () => {
    for (const h of held.values()) release(h.key)
    held.clear()
  }
  // A press meant for another program, or for the console's guide, must not change the channel here
  // (`listening`), nor may one that is still down when broadcastr comes back
  let ignore = new Set<string>()

  const loop = () => {
    const pads = navigator.getGamepads().filter(Boolean) as Gamepad[]
    if (!pads.length) {
      running = false
      direct = false
      readStick = stickReader()
      letGo()
      return
    }
    requestAnimationFrame(loop)
    const now = performance.now()
    const down = new Set<string>()
    let leftX = 0
    let leftY = 0
    for (const gp of pads) {
      gp.buttons.forEach((b, i) => { if (b.pressed && MAP[i]) { down.add(MAP[i]); inHand(gp.index) } })
      const [x = 0, y = 0, rx = 0, ry = 0] = gp.axes
      if (Math.hypot(x, y) > 0.6) inHand(gp.index)
      if (ry < -0.6) down.add('+')
      if (ry > 0.6) down.add('-')
      if (rx < -0.6) down.add('MediaRewind')
      if (rx > 0.6) down.add('MediaFastForward')
      leftX = Math.abs(x) > Math.abs(leftX) ? x : leftX
      leftY = Math.abs(y) > Math.abs(leftY) ? y : leftY
    }
    const stick = readStick(leftX, leftY, now)
    const onPad = [...down].some((b) => b.startsWith('Arrow'))
    if (stick.moving || onPad) steering = now
    if (stick.dir) down.add(stick.dir)
    const frame = Math.min(FRAME_COUNTS, now - before)
    before = now
    if (!listening()) {
      letGo()
      ignore = down
      return
    }
    followFocus()
    for (const button of ignore) if (!down.delete(button)) ignore.delete(button)
    for (const button of down) {
      const h = held.get(button)
      if (!h) {
        usingController()
        askForFocus()
        held.set(button, {
          time: 0,
          last: now,
          key: fromPad(button),
          after: button === stick.dir && !onPad ? STICK_HOLD_AFTER : HOLD_AFTER,
        })
        continue
      }
      // Held down: arrows, the triggers, seeking and the volume repeat. The shoulder buttons
      // don't (a held one would race through the panes, or through channels in the player).
      const repeats = button.startsWith('Arrow')
        || button.startsWith('Media')
        || button === 'LT'
        || button === 'RT'
        || button === '+'
        || button === '-'
      h.time += frame
      if (!repeats || h.time < h.after) continue
      const rate = h.key.startsWith('Page') ? PAGE_RATE : holdEvery(h.time)
      if (now - h.last > rate) { h.last = now; h.key = fromPad(button, true) }
    }
    for (const [button, h] of [...held]) if (!down.has(button)) { held.delete(button); release(h.key) }
  }

  const start = () => {
    if (running) return
    running = true
    requestAnimationFrame(loop)
  }
  window.addEventListener('gamepadconnected', () => {
    prepareSound()
    start()
    toast('Controller connected')
  })
  // A controller that was connected before the page loaded shows up on first button press
  if (navigator.getGamepads().some(Boolean)) start()
  // On a TV there will be one: ready for it, once the page has been drawn
  if (shell?.tv) setTimeout(prepareSound, 1000)
}

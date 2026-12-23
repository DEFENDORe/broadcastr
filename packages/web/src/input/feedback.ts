// What a controller answers with besides the picture: a soft click as the highlight moves, and a
// light touch of vibration when something is chosen or a list has ended.
//
// The sounds are made here from a few sums (no files to load), once, and played from memory. They
// are short and quiet on purpose, and keep out of the way: nothing sounds in the full-screen
// player, over what is being watched. Simply moving never vibrates; a controller that buzzes on
// every step is tiring within a minute.
//
// Only a controller's presses call `feedback` (gamepad.ts, and app/shortcuts.ts for a held button), so the
// mouse and the keyboard stay silent. Settings > Keyboard & controller has the choices, kept on
// this device.

import { createStore } from '../lib/store'
import { shell } from '../shell/shell'
import { tone, TONES, type Cue } from './tones'

export type Loudness = 'off' | 'quiet' | 'normal'
const KEY = 'bcr.feedback'
export type Strength = 'off' | 'light' | 'strong'
interface Choices { sound: Loudness, touch: Strength }

function saved (): Choices {
  const choices: Choices = { sound: 'normal', touch: 'light' }
  try {
    const was = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Choices>
    if (was.sound === 'off' || was.sound === 'quiet') choices.sound = was.sound
    if (was.touch === 'off' || was.touch === 'strong') choices.touch = was.touch
  } catch { /* storage off, or not ours */ }
  return choices
}
export const feedbackStore = createStore<Choices>(saved())

export function chooseFeedback (patch: Partial<Choices>) {
  feedbackStore.set(patch)
  try { localStorage.setItem(KEY, JSON.stringify(feedbackStore.get())) } catch { /* storage off or full */ }
}

// ---- Sound
const VOLUME: Record<Loudness, number> = { off: 0, quiet: 0.4, normal: 1 }
/** Closer together than this they run into one noise */
const APART = 0.04
/** Nothing to play for this long (ms): let the sound hardware rest */
const REST = 30_000

let ctx: AudioContext | null = null
let sounds: Map<Cue, AudioBuffer> | null = null
let last = 0
let resting: ReturnType<typeof setTimeout> | undefined

/** The sound hardware, opened if it isn't yet, and left to rest again after a while */
function openSound (): AudioContext {
  ctx ??= new AudioContext({ latencyHint: 'interactive' })
  clearTimeout(resting)
  resting = setTimeout(() => { void ctx?.suspend().catch(() => undefined) }, REST)
  return ctx
}

/**
 * Opens the sound hardware before it is needed. That can hold up the whole page for half a second,
 * which on the first press of a button is a press that seems to do nothing.
 */
export function prepareSound () {
  if (ctx || feedbackStore.get().sound === 'off' || typeof AudioContext === 'undefined') return
  try { openSound() } catch { /* no sound on this device */ }
}

function play (cue: Cue, held: boolean) {
  const volume = VOLUME[feedbackStore.get().sound]
  if (!volume || typeof AudioContext === 'undefined') return
  try {
    const ctx = openSound()
    if (ctx.state !== 'running') {
      // Not allowed yet, or resting. This one is let go: played late it would belong to nothing.
      void ctx.resume().catch(() => undefined)
      if (ctx.currentTime === 0) return
    }
    if (!sounds) {
      sounds = new Map()
      for (const name of Object.keys(TONES) as Cue[]) {
        const samples = tone(name, ctx.sampleRate)
        const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate)
        buffer.copyToChannel(samples, 0)
        sounds.set(name, buffer)
      }
    }
    if (ctx.currentTime - last < APART && last) return
    last = ctx.currentTime
    const source = ctx.createBufferSource()
    source.buffer = sounds.get(cue)!
    // A shade higher or lower each time, so a run of them doesn't sound like a machine
    source.playbackRate.value = 0.97 + Math.random() * 0.06
    const gain = ctx.createGain()
    gain.gain.value = volume * (held ? 0.5 : 1)
    source.connect(gain).connect(ctx.destination)
    source.start()
  } catch { /* no sound on this device: nothing else depends on it */ }
}

// ---- Vibration. A controller has a light, quick motor and a heavy, slow one. They are weights on
// an axle that have to get going first: much shorter or weaker than this and nothing is felt at all.
const TOUCH: Partial<Record<Cue, { ms: number, light: number, heavy: number }>> = {
  select: { ms: 55, light: 0.45, heavy: 0 },
  edge: { ms: 70, light: 0.25, heavy: 0.3 },
}
const STRENGTH: Record<Strength, number> = { off: 0, light: 1, strong: 1.8 }
let pad = -1
/** The controller last pressed: the one in somebody's hands */
export const inHand = (index: number) => { pad = index }

function touch (cue: Cue) {
  const effect = TOUCH[cue]
  const strength = STRENGTH[feedbackStore.get().touch]
  if (!effect || !strength) return
  const light = Math.min(1, effect.light * strength)
  const heavy = Math.min(1, effect.heavy * strength)
  // On a console the app around the page does it: the WebView there can't
  if (shell?.buzz) { shell.buzz(effect.ms, light, heavy); return }
  if (pad < 0) return
  try {
    const motor = navigator.getGamepads?.()[pad]?.vibrationActuator
    void motor?.playEffect('dual-rumble', {
      duration: effect.ms,
      weakMagnitude: light,
      strongMagnitude: heavy,
    }).catch(() => undefined)
  } catch { /* a controller without one */ }
}

/** `held`: one of a run while a button is held down. `silent`: touch only (the full-screen player). */
export function feedback (cue: Cue, { held = false, silent = false } = {}) {
  if (!silent) play(cue, held)
  if (!held) touch(cue)
}

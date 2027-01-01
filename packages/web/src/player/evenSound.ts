// "Even volume": adverts no louder than the programme, quiet channels brought up, and at night the
// bangs brought down to the talking. Done on this device by the browser's own audio engine, which
// runs apart from the page and costs next to nothing, so the server converts nothing for it.
//
//   video ─ back to full volume ─ level ─ squeeze ─ stop peaks ─ the volume it was set to ─ speakers
//                └─ listen (as an ear does) ─ every sixth of a second: Leveller ─┘
//
// Once a video's sound has gone through here there is no way back to the direct route, and if the
// audio engine stands still so does the video. So nothing is touched until somebody turns this on,
// and then not before the engine is really running.

import { createStore, useStore } from '../lib/store'
import { player } from './controller'
import { isIos } from './engines'
import { held } from './ownPlayer'
import { Leveller, loudnessOf, toGain, type Levels } from './loudness'

export type Evenness = 'off' | 'on' | 'night'
export const EVENNESS: [Evenness, string, string][] = [
  ['off', 'Off', 'As it was made'],
  ['on', 'On', 'Tames loud adverts'],
  ['night', 'Night', 'For low volumes'],
]

interface Squeeze { threshold: number, ratio: number, knee: number, attack: number, release: number }
/** `trim`: what the browser's compressor adds by itself, taken off again (measured, dB) */
const MODES: Record<'on' | 'night', { levels: Levels, squeeze: Squeeze, trim: number }> = {
  on: {
    levels: { target: -20, boost: 10, cut: 14 },
    squeeze: { threshold: -20, ratio: 2.5, knee: 10, attack: 0.005, release: 0.25 },
    trim: -4.3,
  },
  night: {
    levels: { target: -20, boost: 14, cut: 16 },
    squeeze: { threshold: -32, ratio: 5, knee: 10, attack: 0.003, release: 0.3 },
    trim: -1.8,
  },
}

const KEY = 'bcr.evenVolume'
const saved = (): Evenness => {
  try { const v = localStorage.getItem(KEY); return v === 'on' || v === 'night' ? v : 'off' } catch { return 'off' }
}
const evenStore = createStore<{ mode: Evenness }>({ mode: saved() })
export const useEvenness = () => useStore(evenStore, (s) => s.mode)

/** iPhones and iPads play their streams past the audio engine: there it would be silence */
export const canEven = () => typeof AudioContext !== 'undefined' && !isIos()

export function chooseEvenness (mode: Evenness) {
  evenStore.set({ mode })
  try { localStorage.setItem(KEY, mode) } catch { /* storage off or full */ }
  if (chain) arrange()
  player.otherPlayer()
  void start()
}

/** How long between two looks at the level (ms), and the samples looked at: about as long */
const EVERY = 170
const SAMPLES = 8192
/** Nothing playing for this long: let the sound hardware rest (ms) */
const REST = 30_000

export interface Chain {
  pre: GainNode
  ear: AnalyserNode
  level: GainNode
  squeeze: DynamicsCompressorNode
  trim: GainNode
  peaks: DynamicsCompressorNode
  post: GainNode
}

/** The nodes, for any kind of context (the measuring does it apart from a video) */
function buildChain (ctx: BaseAudioContext): Chain {
  const gain = () => ctx.createGain()
  const c: Chain = {
    pre: gain(),
    ear: ctx.createAnalyser(),
    level: gain(),
    squeeze: ctx.createDynamicsCompressor(),
    trim: gain(),
    peaks: ctx.createDynamicsCompressor(),
    post: gain(),
  }
  // An ear hardly counts the lowest notes, and voices and cymbals for more
  const high = ctx.createBiquadFilter()
  high.type = 'highshelf'
  high.frequency.value = 1500
  high.gain.value = 4
  const low = ctx.createBiquadFilter()
  low.type = 'highpass'
  low.frequency.value = 60
  c.ear.fftSize = SAMPLES
  c.pre.connect(high).connect(low).connect(c.ear)
  c.pre.connect(c.level).connect(c.squeeze).connect(c.trim).connect(c.peaks).connect(c.post)
  c.peaks.threshold.value = -3
  c.peaks.ratio.value = 20
  c.peaks.knee.value = 0
  c.peaks.attack.value = 0.001
  c.peaks.release.value = 0.1
  return c
}

export function tune (c: Chain, mode: 'on' | 'night') {
  const { squeeze, trim } = MODES[mode]
  c.squeeze.threshold.value = squeeze.threshold
  c.squeeze.ratio.value = squeeze.ratio
  c.squeeze.knee.value = squeeze.knee
  c.squeeze.attack.value = squeeze.attack
  c.squeeze.release.value = squeeze.release
  c.trim.gain.value = toGain(trim)
}

let ctx: AudioContext | null = null
let source: MediaElementAudioSourceNode | null = null
let chain: Chain | null = null
let opening = false
let looking: ReturnType<typeof setInterval> | undefined
let resting: ReturnType<typeof setTimeout> | undefined
const leveller = new Leveller(MODES.on.levels)
const heard = new Float32Array(SAMPLES)

/** Makes sure the engine runs; false when it won't yet (a browser wants a click or a key first) */
async function running (c: AudioContext) {
  if (c.state !== 'running') {
    await Promise.race([c.resume().catch(() => undefined), new Promise((r) => setTimeout(r, 1500))])
  }
  return c.state === 'running'
}

/** Takes the sound of the video, the first time it is wanted */
async function start () {
  if (evenStore.get().mode === 'off' || !canEven()) return
  if (source || opening) { wake(); return }
  opening = true
  try {
    // (the picture doesn't wait for what this adds to the sound, so no more slack than the device needs: with the
    // compressors about 40 ms, which nobody sees on a pair of lips)
    ctx ??= new AudioContext({ latencyHint: 'balanced' })
    if (!await running(ctx)) return
    source = ctx.createMediaElementSource(player.video)
    chain = buildChain(ctx)
    arrange()
    wake()
  } catch { /* no audio engine here: it plays as it always did */ } finally { opening = false }
}

/** Connects it the way that was chosen */
function arrange () {
  if (!ctx || !source || !chain) return
  const { mode } = evenStore.get()
  source.disconnect()
  chain.post.disconnect()
  if (mode === 'off') {
    // Straight through, with as many channels as the speakers take
    ctx.destination.channelCount = ctx.destination.maxChannelCount || 2
    source.connect(ctx.destination)
    return
  }
  ctx.destination.channelCount = 2
  tune(chain, mode)
  leveller.levels = MODES[mode].levels
  followVolume()
  source.connect(chain.pre)
  chain.post.connect(ctx.destination)
}

/** What comes from the video has its volume in it already: undone before measuring, done again after */
function followVolume () {
  if (!chain) return
  const v = Math.max(0.001, player.video.volume)
  chain.pre.gain.value = 1 / v
  chain.post.gain.value = v
}

function look () {
  const v = player.video
  if (!ctx || !chain) return
  // The device was unplugged, the computer slept: without the engine the video stands still too
  if (ctx.state !== 'running') { if (!v.paused) void ctx.resume().catch(() => undefined); return }
  if (evenStore.get().mode === 'off' || v.paused || v.muted || v.readyState < 3) return
  chain.ear.getFloatTimeDomainData(heard)
  const db = leveller.step(loudnessOf(heard), EVERY / 1000)
  chain.level.gain.setTargetAtTime(toGain(db), ctx.currentTime, 0.12)
}

function wake () {
  clearTimeout(resting)
  resting = undefined
  if (!ctx || !source) return
  if (ctx.state !== 'running') void ctx.resume().catch(() => undefined)
  looking ??= setInterval(look, EVERY)
}

function rest () {
  if (!source || resting) return
  resting = setTimeout(() => {
    resting = undefined
    if (!player.video.paused) return
    clearInterval(looking)
    looking = undefined
    void ctx?.suspend().catch(() => undefined)
  }, REST)
}

export function installEvenSound () {
  const v = player.video
  // (the browser's audio engine doesn't hear the TV app's own player)
  held.push(() => evenStore.get().mode !== 'off')
  v.addEventListener('play', () => void start())
  v.addEventListener('playing', () => void start())
  v.addEventListener('emptied', () => { leveller.fresh(); if (v.paused) rest() })
  v.addEventListener('pause', rest)
  v.addEventListener('volumechange', followVolume)
  // (a browser that wanted a click or a key first has had one now)
  const touched = () => { if (!source && !v.paused) void start() }
  window.addEventListener('pointerup', touched)
  window.addEventListener('keyup', touched)
}

/** For looking at what it does (the developer's handle on the player, and tests) */
export const evenSound = { get ctx () { return ctx }, get chain () { return chain }, get source () { return source } }

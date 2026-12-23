// The sounds a controller makes, as plain sums: no page or sound hardware needed, so they can be
// tested (packages/web/test/tones.test.mjs). feedback.ts plays them.

/** move: on to the next thing. select: chosen. back: a step back. edge: nothing further that way. */
export type Cue = 'move' | 'select' | 'back' | 'edge'

interface Part {
  /** starts this long (ms) into the sound */
  at: number
  from: number
  /** slides to this pitch (Hz) */
  to: number
  /** time (ms) to fade to a third */
  fade: number
  level: number
}
interface Tone { ms: number, parts: Part[], /** how much of a tap there is at the start */ tap: number }

export const TONES: Record<Cue, Tone> = {
  move: { ms: 45, tap: 0.028, parts: [{ at: 0, from: 1250, to: 900, fade: 7, level: 0.085 }] },
  select: {
    ms: 110,
    tap: 0.03,
    parts: [
      { at: 0, from: 620, to: 660, fade: 16, level: 0.1 },
      { at: 34, from: 930, to: 960, fade: 20, level: 0.075 },
    ],
  },
  back: {
    ms: 110,
    tap: 0.02,
    parts: [
      { at: 0, from: 700, to: 620, fade: 14, level: 0.08 },
      { at: 32, from: 470, to: 430, fade: 20, level: 0.085 },
    ],
  },
  edge: { ms: 80, tap: 0.012, parts: [{ at: 0, from: 170, to: 120, fade: 17, level: 0.16 }] },
}
/** Samples rise from nothing over this long (ms): a sound that starts at once cracks */
const RISE = 1.2

export function tone (cue: Cue, rate: number): Float32Array<ArrayBuffer> {
  const { ms, parts, tap } = TONES[cue]
  const length = Math.ceil(ms / 1000 * rate)
  const out = new Float32Array(length)
  for (const part of parts) {
    const first = Math.round(part.at / 1000 * rate)
    let turn = 0
    for (let i = first; i < length; i++) {
      const t = (i - first) / rate * 1000
      const pitch = part.to + (part.from - part.to) * Math.exp(-t / part.fade)
      turn += 2 * Math.PI * pitch / rate
      out[i] += Math.sin(turn) * part.level * Math.min(1, t / RISE) * Math.exp(-t / part.fade)
    }
  }
  // The tap: a few milliseconds of noise, the same every time, with its sharpest part taken off
  let seed = 7
  let soft = 0
  for (let i = 0; i < length; i++) {
    const t = i / rate * 1000
    if (t > 12) break
    seed = (seed * 16807) % 2147483647
    soft += (seed / 1073741823.5 - 1 - soft) * 0.35
    out[i] += soft * tap * Math.min(1, t / RISE) * Math.exp(-t / 2.2)
  }
  // …and it ends at nothing
  const tail = Math.min(length, Math.round(rate * 0.005))
  for (let i = 0; i < tail; i++) out[length - 1 - i] *= i / tail
  return out
}

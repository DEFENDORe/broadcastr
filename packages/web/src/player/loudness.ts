// The sums behind "Even volume": how loud the sound has been lately, and how much to turn it up or
// down so that channels, films and adverts come out about the same. No audio in here, so it can be
// tested (packages/web/test/loudness.test.mjs); evenSound.ts measures, and does what comes out.

export interface Levels {
  /** Where the sound should sit (dB below the loudest there is) */
  target: number
  /** The most it is turned up, and down (dB) */
  boost: number
  cut: number
}

/** Quieter than this is silence, not quiet sound: turning it up would only bring out hiss (dB) */
const SILENCE = -55
/**
 * How quickly it follows, in seconds. Too loud is put right at once; quiet may well be meant, so that is given
 * time.
 */
const LOUDER = 1.2
const QUIETER = 6
/** Much quieter at once: a pause between words, which is hardly followed, or else an advert that has ended, and then
 *  the programme must not stay too quiet to hear. Which it is shows in how long it lasts. */
const PAUSE_BY = 8
const PAUSE = 14
const PAUSE_FOR = 1.4
const OVER = 2.5
/** Something else has started: what came before says nothing about it, so it is sized up quickly */
const NEW = 0.4
const NEW_FOR = 2.5

export class Leveller {
  private level: number | null = null
  private newFor = NEW_FOR
  private quietFor = 0
  constructor (private want: Levels) {}

  set levels (want: Levels) { this.want = want }

  /** Another channel or film */
  fresh () { this.newFor = NEW_FOR }

  /** `db`: how loud the last `seconds` were. Returns how much to turn it up (or, below 0, down), in dB. */
  step (db: number, seconds: number): number {
    if (db > SILENCE) {
      if (this.level === null) this.level = db
      const by = db - this.level
      this.quietFor = by < -PAUSE_BY ? this.quietFor + seconds : 0
      const down = !this.quietFor ? QUIETER : this.quietFor < PAUSE_FOR ? PAUSE : OVER
      const pace = this.newFor > 0 ? NEW : by > 0 ? LOUDER : down
      this.level += by * (1 - Math.exp(-seconds / pace))
      this.newFor -= seconds
    }
    if (this.level === null) return 0
    const { target, boost, cut } = this.want
    return Math.min(boost, Math.max(-cut, target - this.level))
  }
}

export const toGain = (db: number) => 10 ** (db / 20)

/** How loud these samples are, in dB */
export function loudnessOf (samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return 10 * Math.log10(sum / samples.length + 1e-12)
}

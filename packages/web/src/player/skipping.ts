// Back and forward by some seconds: presses that follow quickly are added up and done as one jump.

import { playerStore } from './state'
import { osd, fmtSkip } from './note'
import type { PlayerController } from './controller'

const get = playerStore.get

export class Skipping {
  constructor (private readonly player: PlayerController) {}

  private skipSum = 0
  private skipShown = 0
  /** How far back and forward there was to skip when the first press came (seconds) */
  private skipFrom: [number, number] = [-Infinity, Infinity]
  private skipTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Back or forward by some seconds. The first press jumps at once; presses that follow quickly
   * (a held key, a controller trigger) are added up and done as one jump, so a converted stream
   * isn't restarted for every press. The total so far shows on screen.
   */
  skip (seconds: number) {
    const s = get()
    // (still being asked for, and only the server knows from where on: from there no step leads anywhere)
    if (!s.item || (s.live && !this.player.ts) || (!s.live && this.player.currentSeconds() === undefined)) return
    if (this.player.person({ what: 'skip', by: seconds })) return
    const running = this.skipTimer !== undefined
    if (!running) this.skipFrom = this.skipRoom()
    // (no further than there is: held to the end of a five-minute film it said "+14:30", and each press too many
    // had to be taken back before it went the other way)
    const [least, most] = this.skipFrom
    const shown = Math.round(Math.max(least, Math.min(most, this.skipShown + seconds)))
    seconds = shown - this.skipShown
    clearTimeout(this.skipTimer)
    if (running) this.skipSum += seconds; else this.player.skipNow(seconds)
    // (a jump that has to ask for the stream again begins a new play, which forgets the skips of the last)
    this.skipShown = shown
    const total = shown === 0 ? '0 s' : `${shown > 0 ? '+' : '−'}${fmtSkip(Math.abs(shown))}`
    osd(total, shown < 0 ? 'back' : 'forward', undefined, running ? this.skipPlace() : undefined)
    this.skipTimer = setTimeout(() => {
      this.skipTimer = undefined
      const n = this.skipSum
      this.skipSum = 0
      this.skipShown = 0
      if (n) this.player.skipNow(n)
    }, 450)
  }

  /** Something else plays now: what was pressed for the last thing isn't for this one */
  forgetSkips () {
    clearTimeout(this.skipTimer)
    this.skipTimer = undefined
    this.skipSum = this.skipShown = 0
  }

  private skipRoom (): [number, number] {
    const s = get()
    if (s.timeshift) {
      return [Math.min(0, (s.bufferStart - s.position) / 1000), Math.max(0, (s.liveEdge - s.position) / 1000)]
    }
    const at = this.player.currentSeconds() ?? s.position
    return [-at, s.duration > 0 ? Math.max(0, s.duration - at) : Infinity]
  }

  /** Where the presses so far will land, within what there is */
  private skipPlace () {
    const s = get()
    const [from, to, unit] = s.timeshift ? [s.bufferStart, s.liveEdge, 1000] : [0, s.duration || Infinity, 1]
    return Math.max(from, Math.min(to, s.position + this.skipSum * unit))
  }
}

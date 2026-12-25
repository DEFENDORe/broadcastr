// A live channel's closed captions. The server reads them out of the channel's pictures (no browser does) and
// says what is on the caption screen from which of the stream's own times; here that is put on a text track of
// the video, timed by the same clock the picture has. Asked for every second while they are on.

const EVERY = 1000
/** A caption that nothing has replaced or taken away stays this long at most (s) */
const LASTS = 12
/** Captions further back than this (s) are taken off the track again */
const KEPT = 180

export interface CaptionEvent { pts: number, text: string }
export interface Placed { start: number, end: number, text: string }

/**
 * Where the events go on the video's clock (`base`: the stream's time, in seconds, that the video's 0 stands
 * for). Each screen lasts until the next; `open`: the one still showing from before, which the first of these
 * ends. What to add, when the open one ends (undefined: it goes on), and which is open after.
 */
export function placeCaptions (events: CaptionEvent[], base: number, open: Placed | null) {
  const add: Placed[] = []
  let closeAt: number | undefined
  let last = open
  for (const e of events) {
    const at = e.pts / 1000 - base
    if (last) {
      if (last === open) closeAt = Math.max(open.start + 0.05, at)
      else last.end = Math.max(last.start + 0.05, at)
    }
    last = null
    if (e.text) {
      last = { start: at, end: at + LASTS, text: e.text }
      add.push(last)
    }
  }
  return { add, closeAt, open: last }
}

export class LiveCaptions {
  private timer: ReturnType<typeof setInterval> | undefined
  private el: HTMLTrackElement | null = null
  private open: { placed: Placed, cue: VTTCue } | null = null
  private base: number | undefined
  private busy = false
  /** The channel's picture carries none: said once, by whoever asked */
  none = false

  /** `where`: the address to ask at just now, and the video's clock (undefined: not known yet) */
  constructor (private video: HTMLVideoElement, private where: () => { url: string, base: number } | undefined) {}

  start () {
    if (this.timer) return
    const el = this.el = document.createElement('track')
    el.kind = 'captions'
    el.label = 'Captions'
    el.dataset.live = '1'
    this.video.appendChild(el)
    // (kept, not drawn by the browser: the app draws what is due itself, see Subtitles.tsx)
    el.track.mode = 'hidden'
    this.timer = setInterval(() => void this.ask(), EVERY)
    void this.ask()
  }

  stop () {
    clearInterval(this.timer)
    this.timer = undefined
    // (its lines first, and off: a caption that was showing went on showing after its track was gone)
    this.clear()
    if (this.el) this.el.track.mode = 'disabled'
    this.el?.remove()
    this.el = null
    this.open = null
    this.base = undefined
  }

  private clear () {
    const track = this.el?.track
    for (const c of Array.from(track?.cues ?? [])) track!.removeCue(c)
    this.open = null
  }

  private async ask () {
    const at = this.where()
    const el = this.el
    if (!at || !el || this.busy) return
    this.busy = true
    const answer = await fetch(at.url).then((r) => (r.ok ? r.json() : null), () => null) as
      { events?: CaptionEvent[], none?: boolean } | null
    this.busy = false
    if (this.el !== el || !answer) return
    this.none = !!answer.none
    const track = el.track
    // (the stream was asked for again, and the video's clock is another: what was placed by the old one is gone)
    if (this.base !== undefined && Math.abs(this.base - at.base) > 0.5) this.clear()
    this.base = at.base
    if (track.mode !== 'hidden') track.mode = 'hidden'
    const placed = placeCaptions(answer.events ?? [], at.base, this.open?.placed ?? null)
    if (placed.closeAt !== undefined && this.open) this.open.cue.endTime = placed.closeAt
    let lastCue: VTTCue | null = null
    for (const p of placed.add) {
      if (p.end <= 0) continue
      try {
        lastCue = new VTTCue(Math.max(0, p.start), p.end, p.text)
        track.addCue(lastCue)
      } catch { lastCue = null }
    }
    if (placed.open !== this.open?.placed) {
      this.open = placed.open && lastCue ? { placed: placed.open, cue: lastCue } : null
    }
    const old = this.video.currentTime - KEPT
    for (const c of Array.from(track.cues ?? [])) if (c.endTime < old) track.removeCue(c)
  }
}

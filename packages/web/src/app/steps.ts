// The browser's history as the app's own steps: a page, a dialog on it, and the full-screen picture, which is a step
// too, so that a phone's Back leaves the picture and not the page behind it (or the whole app). nav.ts says what the
// steps are of; the sums are here, with no page to touch, so they can be tested with a pretend history
// (packages/web/test/nav.test.mjs).
//
// The one thing to know: `history.back()` only happens a moment later (`popstate`). Until then nothing may be added,
// or it is that which is taken off again. So whatever comes meanwhile waits.

/** One entry of the browser's history */
export interface Step<S> {
  broadcastr: S
  /** How many pages and dialogs deep. The full-screen picture has the number of the page it is over. */
  depth: number
  /** This is the full-screen picture over that page */
  full?: boolean
  /** A dialog over the full-screen picture (the remote, say): Back leads to the picture again */
  over?: boolean
  /** Which start of the page made it: a dialog's contents don't outlive that */
  load?: string
  /** Whose it was: another profile isn't shown somebody else's pages */
  who?: string
}

export interface Host<S> {
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'back'>
  /** Puts a page on the screen */
  show: (state: S) => void
  /** Is a picture full screen? */
  full: () => boolean
  /** Makes the picture small again (Back was pressed) */
  leaveFull: () => void
  who: () => string | undefined
  /** The page itself, without what was open on it */
  bare: (state: S) => S
  /** Without its dialog */
  closed: (state: S) => S
  same: (a: S, b: S) => boolean
  /** This start of the page */
  load: string
  /** Does the full-screen picture get a step? (A TV app's Back is our own business from beginning to end.) */
  steps: boolean
  later: (fn: () => void, ms: number) => void
}

/** The browser never said that it went back: gone on without it (ms) */
const LOST = 1500

export class Steps<S extends { dialog: unknown }> {
  private top: Step<S>
  /** On our way back. `own`: only over something that is no longer there, which nobody asked for */
  private going: { own: boolean } | null = null
  private waiting: (S | 'back')[] = []
  private due = false

  constructor (private host: Host<S>, first: S) {
    this.top = this.entry(first, 0)
  }

  /** The page was started. `again`: it goes on where it was, if it was here before (it was loaded anew). */
  start (again: boolean) {
    const was = this.host.history.state as Step<S> | null
    if (again && was?.broadcastr) {
      this.top = was
      this.host.show(this.host.closed(was.broadcastr))
      this.changed()
    } else this.host.history.replaceState(this.top, '')
  }

  /** How deep the page on screen is */
  get depth () {
    const pages = this.waiting.reduce((n, w) => n + (w === 'back' ? -1 : 1), 0)
    return Math.max(0, this.top.depth - (this.going && !this.going.own ? 1 : 0) + pages)
  }

  /** On its way back because somebody closed something: that is as good as closed */
  get leaving () { return !!this.going && !this.going.own }

  /** Who it is, is known now: where another profile was is nobody else's page */
  signedIn (who: string) {
    if (this.top.who && this.top.who !== who && !this.going) this.replace(this.host.bare(this.top.broadcastr))
    if (this.going) return
    this.top = { ...this.top, who }
    this.host.history.replaceState(this.top, '')
  }

  private entry (state: S, depth: number): Step<S> {
    return { broadcastr: state, depth, load: this.host.load, who: this.host.who() }
  }

  /** On to another page, or a dialog on this one */
  push (state: S) {
    this.host.show(state)
    if (this.going) this.waiting.push(state)
    else this.add(state)
  }

  private add (state: S) {
    const { top, host } = this
    const next = this.entry(state, top.depth + 1)
    // A dialog over the picture goes on top of it. Any other page takes the picture's place, which gets a step of
    // its own again if it is still full screen
    const over = !!state.dialog && host.full() && (!!top.full || !!top.over)
    if (over) next.over = true
    this.top = next
    if (top.full && !over) host.history.replaceState(next, '')
    else host.history.pushState(next, '')
    this.changed()
  }

  /** In place of the page that is there */
  replace (state: S) {
    this.host.show(state)
    // (what waits is of a page that is being left)
    if (this.going) { this.waiting = [state]; return }
    this.top = { ...this.top, broadcastr: state }
    this.host.history.replaceState(this.top, '')
  }

  /** One step back. False: there is none. */
  back (): boolean {
    this.settle()
    if (this.depth <= 0) return false
    // (pressed again before the last one was done: it is meant for the page that one leads to)
    if (this.going) this.waiting.push('back')
    else this.go(false)
    return true
  }

  /** The picture became full screen, or small again. Not acted on at once: one film may make way for the next. */
  changed () {
    if (this.due) return
    this.due = true
    this.host.later(() => { this.due = false; this.settle() }, 0)
  }

  /** The picture that is no longer there, or a dialog from before the page was loaded: nobody is to land on those */
  private gone (s: Step<S>) {
    return (!!s.full && !this.host.full()) || (!!s.broadcastr.dialog && s.load !== this.host.load)
  }

  private settle () {
    if (this.going) return
    const { top, host } = this
    if (this.gone(top)) {
      if (top.full || top.depth > 0) this.go(true)
      return
    }
    if (!host.steps || !host.full() || top.full || top.over) return
    this.top = { ...this.entry(top.broadcastr, top.depth), full: true }
    host.history.pushState(this.top, '')
  }

  private go (own: boolean) {
    const mine = this.going = { own }
    this.host.history.back()
    this.host.later(() => { if (this.going === mine) this.arrived({ ...this.top, full: false }, true) }, LOST)
  }

  /** The browser went back, or on: because we asked, or because somebody pressed its button */
  popped (state: Step<S> | null) {
    const now = state?.broadcastr ? state : this.entry(this.top.broadcastr, 0)
    const asked = !!this.going
    const was = this.top
    if (!asked && was.full && !now.full && this.host.full()) this.host.leaveFull()
    this.arrived(now, asked)
  }

  private arrived (now: Step<S>, asked: boolean) {
    const { host } = this
    this.going = null
    const me = host.who()
    if (now.who && me && now.who !== me) now = { ...now, broadcastr: host.bare(now.broadcastr) }
    this.top = now
    const next = this.waiting
    this.waiting = []
    if (!asked || !next.some((w) => w !== 'back')) {
      host.show(now.load === host.load ? now.broadcastr : host.closed(now.broadcastr))
    }
    for (const w of next) {
      if (this.going) this.waiting.push(w)
      else if (w === 'back') this.back()
      // (a dialog closed on the way to the page it was on)
      else if (!host.same(this.top.broadcastr, w)) this.add(w)
    }
    this.settle()
  }
}

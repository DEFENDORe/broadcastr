// How each thing that was played went: how long until its picture, how often it stopped, why nothing came. A log of
// faults alone doesn't say that a channel took nine seconds, or that somebody tried seven and saw none of them.
// Plain sums, tested (packages/web/test/diary.test.mjs); app/tells.ts tells the server.

export interface Seen {
  /** What is played: the same as long as it is the same thing, however often it is asked for again */
  key: string | null
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error'
  /** The provider says all its streams are in use */
  waiting: boolean
  error: string | null
  /** It is locked, and somebody is being asked for the PIN: that is no waiting for a picture */
  asks?: boolean
}

export interface Told {
  what: 'started' | 'stuck' | 'ended'
  key: string
  /** Until its first picture (ms); not there when none came */
  start?: number
  /** Since it was asked for (ms) */
  since: number
  /** With a moving picture (ms) */
  played: number
  /** How often it stopped to wait after that, for how long in all, and the longest (ms) */
  stops: number
  stopped: number
  longest: number
  /** Of the waiting, how much was for a provider that said it was full (ms) */
  full: number
  error?: string
}

/** No picture after this long: said at once, as somebody who gives up may switch the TV off */
const STUCK = 15_000
/** Stops shorter than this are not seen */
const SHORT = 700

interface Play {
  key: string
  began: number
  start?: number
  played: number
  stops: number
  stopped: number
  longest: number
  full: number
  stuck: boolean
  /** Since when it has been doing what it does */
  since: number
  doing: 'waits' | 'plays' | 'rests'
  isFull: boolean
}

export class Diary {
  private play: Play | null = null

  /** To be shown every change, and now and then in between. What is worth telling, if anything */
  look (now: number, s: Seen): Told[] {
    const out: Told[] = []
    const p = this.play
    if (p && this.asking) p.began += now - this.last
    this.asking = !!s.asks
    if (p) {
      const over = s.key !== p.key || s.status === 'idle' || s.status === 'error'
      this.count(p, now)
      if (over) {
        out.push(this.tell('ended', p, now, s.key === p.key && s.status === 'error' ? s.error ?? 'failed' : undefined))
        this.play = null
      }
    }
    if (!this.play && s.key && s.status !== 'idle' && s.status !== 'error') {
      this.play = {
        key: s.key, began: now, played: 0, stops: 0, stopped: 0, longest: 0, full: 0, stuck: false,
        since: now, doing: 'waits', isFull: s.waiting,
      }
    }
    const on = this.play
    if (!on) return out
    const doing = s.status === 'playing' ? 'plays' : s.status === 'paused' ? 'rests' : 'waits'
    if (doing !== on.doing) {
      const took = now - on.since
      if (on.doing === 'waits' && on.start !== undefined && took >= SHORT) {
        on.stops++
        on.stopped += took
        on.longest = Math.max(on.longest, took)
      }
      on.doing = doing
      on.since = now
    }
    on.isFull = s.waiting
    if (doing === 'plays' && on.start === undefined) {
      on.start = now - on.began
      out.push(this.tell('started', on, now))
    } else if (on.start === undefined && !on.stuck && !s.asks && doing === 'waits' && now - on.began >= STUCK) {
      on.stuck = true
      out.push(this.tell('stuck', on, now))
    }
    return out
  }

  private asking = false
  private last = 0
  /** Adds what went by since the last look to what it was doing */
  private count (p: Play, now: number) {
    const by = now - Math.max(this.last, p.began)
    this.last = now
    if (by <= 0) return
    if (p.doing === 'plays') p.played += by
    else if (p.doing === 'waits' && p.isFull) p.full += by
  }

  private tell (what: Told['what'], p: Play, now: number, error?: string): Told {
    const still = p.doing === 'waits' && p.start !== undefined ? now - p.since : 0
    const more = still >= SHORT
    return {
      what, key: p.key, start: p.start, since: now - p.began, played: p.played,
      stops: p.stops + (more ? 1 : 0), stopped: p.stopped + (more ? still : 0),
      longest: Math.max(p.longest, more ? still : 0), full: p.full, error,
    }
  }
}

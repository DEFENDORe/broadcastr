// Keeps requests to one outside service at a polite pace. A limit on how many run at once says
// nothing about how many start each second (four at a time against a service that answers in
// 50 ms is 80 a second), and services count per second. Callers wait their turn here, a fixed
// gap apart; when the service says "too many" everyone stops for as long as it asks, longer each
// time it has to say so again.

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class Pace {
  private nextAt = 0
  private pausedUntil = 0
  private strikes = 0
  private readonly gap: number

  /** `perSecond`: the most requests that may start in a second. `maxPause`: the longest stop after a refusal (ms). */
  constructor (perSecond: number, private maxPause = 60_000) { this.gap = Math.ceil(1000 / perSecond) }

  /** Resolves when the caller may send its request */
  async turn (): Promise<void> {
    for (;;) {
      const now = Date.now()
      const at = Math.max(now, this.nextAt, this.pausedUntil)
      this.nextAt = at + this.gap
      if (at > now) await sleep(at - now)
      // A refusal may have arrived while this one waited: then it waits again, behind the pause
      if (Date.now() >= this.pausedUntil) return
    }
  }

  /**
   * The service refused a request for coming too fast. Everyone stops: for as long as it asked
   * (`retryAfterSeconds`), or two seconds, doubled for each refusal in a row. Returns the stop in ms.
   */
  refused (retryAfterSeconds?: number): number {
    const asked = Number(retryAfterSeconds) > 0 ? Number(retryAfterSeconds) * 1000 : 2000
    const wait = Math.min(this.maxPause, asked * 2 ** this.strikes)
    this.strikes = Math.min(this.strikes + 1, 6)
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + wait)
    return wait
  }

  /** A request went through: the next refusal starts from the short stop again */
  ok () { this.strikes = 0 }

  /** Stop everything for a while (the service is failing, or refuses the key) */
  pause (ms: number) { this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms) }

  get paused () { return Date.now() < this.pausedUntil }
}

// The parts of a provider's film that have been read on this device, in the film's own seconds. Of those the
// server has kept what it sent (stream/filmKept.ts) and can make a picture: the seek bar asks here before it
// asks for one, and the list goes to the server with the place in the film, and to a phone used as the remote.

export class SeenParts {
  private parts: [number, number][] = []

  clear () { this.parts = [] }

  /** From here to there has been read: joined with what it touches (a film watched in a few stretches has a few) */
  add (from: number, to: number) {
    this.parts = this.parts.filter(([a, b]) => {
      if (b < from || a > to) return true
      from = Math.min(from, a)
      to = Math.max(to, b)
      return false
    })
    this.parts.push([from, to])
  }

  /** Has the film been read at this place (seconds)? A little in from the edges, where a picture begins */
  has (t: number) { return this.parts.some(([a, b]) => t >= a && t <= b - 2) }

  /** All of it, to the second */
  all (): [number, number][] { return this.parts.map(([a, b]) => [Math.max(0, Math.floor(a)), Math.floor(b)]) }
}

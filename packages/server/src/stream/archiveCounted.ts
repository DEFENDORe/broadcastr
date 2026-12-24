// How long a provider goes on counting a programme from its archive after it ended here. It is known to do so for
// minutes at times, with the connection long closed (checked: ours closes within milliseconds of the player
// leaving), and nobody knows what decides it. So it is watched, and the log says what was seen, with how long the
// programme was and how long it had been open: the only way to find out what those times have in common.
// Nothing is opened for this: the provider is only asked how many streams it counts, a few times, further and
// further apart, and no more once something else plays on that login.

/** When to look, in seconds after it ended: a few seconds of counting is every provider's way */
const LOOKS = [5, 20, 40, 60, 120, 180, 240, 300, 420, 600]
/** Counted for less than this (s), it is nothing to tell */
const WORTH = 20

export interface Ended {
  /** How many streams the provider counts on that login, if it says */
  counted: () => Promise<{ active: number, most: number } | undefined>
  /** How many of ours are open there */
  inUse: () => number
  log: (line: string) => void
  /** What was asked for, in words for the log ("210 minutes from …"), and for how long it was open (ms) */
  asked: string
  open: number
  /** (for the tests: when to look, in ms) */
  looks?: number[]
}

const watched = new Map<string, { stop: boolean }>()

/** A programme from the archive has ended on this login (`key`): look how long the provider counts it */
export function archiveEnded (key: string, of: Ended): Promise<void> {
  const prior = watched.get(key)
  if (prior) prior.stop = true
  const mine = { stop: false }
  watched.set(key, mine)
  const ended = Date.now()
  const looks = of.looks ?? LOOKS.map((s) => s * 1000)
  const said = (ms: number) => `${Math.round(ms / 1000)} s`
  const about = `a programme from its archive${of.asked} that had been open for ${said(of.open)}`
  return (async () => {
    let last = 0
    for (const at of looks) {
      await new Promise<void>((done) => { setTimeout(done, Math.max(0, ended + at - Date.now())).unref?.() })
      if (mine.stop) return
      if (of.inUse() > 0) {
        // (what it counts now is that; but it was still counting when that was asked for)
        if (last >= WORTH * 1000 || (of.looks && last)) {
          of.log(`the provider was still counting ${about} ${said(last)} after it ended, when the next stream was asked for`)
        }
        return
      }
      const n = await of.counted().catch(() => undefined)
      if (mine.stop || !n) return
      if (n.active === 0) {
        if (last >= WORTH * 1000 || (of.looks && last)) {
          of.log(`the provider went on counting ${about} for ${said(last)} to ${said(at)} after it ended`)
        }
        return
      }
      last = at
    }
    of.log(`the provider is still counting ${about}, ${said(last)} after it ended`)
  })().finally(() => { if (watched.get(key) === mine) watched.delete(key) })
}

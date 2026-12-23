// The small pictures shown while looking for a place: which one to ask the server for, and what to
// show until it is there. One is asked for at a time, always for where the pointer is now, so
// sweeping along the whole film doesn't leave a hundred requests behind.

import { useEffect, useState } from 'react'
import { createStore, useStore } from '../lib/store'

/** A picture for every ten seconds */
export const STEP = 10
/** Until the right one is there, the nearest there is will do, if it is no further off than this */
const NEAR = 60
/** Then those on either side, as that is where the pointer goes next */
const AROUND = [1, -1, 2, -2]
const KEEP = 300
/** This many that can't be had in a row: there are none (an odd file, a drive that has gone) */
const GIVE_UP = 3

/** The place in the film (seconds) whose picture is shown for `at` */
export const placeOf = (at: number) => Math.max(0, Math.round(at / STEP) * STEP)

/** The picture to show for `place`, of those that are there */
export function nearest (there: Iterable<number>, place: number): number | undefined {
  let best: number | undefined
  for (const t of there) {
    const off = Math.abs(t - place)
    if (off <= NEAR && (best === undefined || off < Math.abs(best - place))) best = t
  }
  return best
}

const loadedStore = createStore({ n: 0 })
let base = ''
let there = new Map<number, HTMLImageElement>()
let refused = new Set<number>()
let failures = 0
let wanted: number | undefined
let loading = false
/** Who asked last: the bar and the note over the picture may both be there */
let asking: object | undefined

/** Asks for the next one, if there is one to ask for */
function load () {
  if (loading || wanted === undefined || !base || failures >= GIVE_UP) return
  const place = wanted
  const next = [0, ...AROUND].map((n) => place + n * STEP).find((t) => t >= 0 && !there.has(t) && !refused.has(t))
  if (next === undefined) return
  loading = true
  const from = base
  const img = new Image()
  const done = (ok: boolean) => {
    loading = false
    if (from === base) {
      failures = ok ? 0 : failures + 1
      if (ok) there.set(next, img); else refused.add(next)
      if (there.size > KEEP) there.delete(there.keys().next().value!)
      loadedStore.set({ n: loadedStore.get().n + 1 })
    }
    load()
  }
  // (unpacked before it is shown: a picture that is swapped in half ready flickers)
  img.onload = () => { img.decode().then(() => done(true), () => done(false)) }
  img.onerror = () => done(false)
  img.src = `${from}?t=${next}`
}

/** The picture for `at` (seconds), from what is playing at `address`. Undefined: none, or not yet. */
export function useStill (address: string, at: number | null): string | undefined {
  useStore(loadedStore, (s) => s.n)
  const place = at === null || !address ? undefined : placeOf(at)
  const [mine] = useState({})
  useEffect(() => {
    if (place === undefined) return
    if (address !== base) {
      base = address
      there = new Map()
      refused = new Set()
      failures = 0
    }
    asking = mine
    wanted = place
    load()
    return () => { if (asking === mine) wanted = undefined }
  }, [address, place, mine])
  if (place === undefined || address !== base) return undefined
  const t = nearest(there.keys(), place)
  return t === undefined ? undefined : there.get(t)!.src
}

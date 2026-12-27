// EPG cache: loads programmes for just the channels being displayed (from the server),
// batched per animation frame, and keeps them normalized in memory.

import { backend } from '../backend'
import type { Programme } from '@broadcastr/core/types'
import { appStore } from '../app/state'
import { isLight } from '../lib/light'
import { HOUR } from '@broadcastr/core/lib/util'

/**
 * This much is asked for: the guide goes three days ahead, and may stay open for a while before it is asked again.
 * With all there is (a week and more) a screenful of channels was two megabytes, most of it never looked at.
 */
const AHEAD = 4 * 24 * HOUR
/** Older than this (ms) it is fetched again when it is next looked at, or a guide left open would run out */
const KEEPS = 12 * HOUR
/** So many channels are kept, those last looked at: some 70 KB each */
const most = () => (isLight() ? 150 : 600)
/** What was looked at this recently (ms) may be on the screen still, which is drawn anew every quarter minute */
const ON_SCREEN = 40_000
/** Asked for at a time */
const BATCH = 50

interface Kept { list: Programme[], fetched: number, used: number }

type Listener = () => void

/** Sort, drop duplicates, clip overlaps. */
function normalize (list: Programme[]): Programme[] {
  list.sort((a, b) => a.start - b.start)
  const out: Programme[] = []
  for (const p of list) {
    const prev = out[out.length - 1]
    if (prev) {
      if (p.start === prev.start) continue
      if (prev.stop > p.start) out[out.length - 1] = { ...prev, stop: p.start }
    }
    if (p.stop > p.start) out.push(p)
  }
  return out
}

class EpgCache {
  private cache = new Map<string, Kept>()
  /** Cached, but newer guide data has been imported since: still shown, fetched again when next looked at */
  private stale = new Set<string>()
  private queue = new Set<string>()
  private loading = new Set<string>()
  private listeners = new Set<Listener>()
  private scheduled = false
  version = 0
  private lastVersion = -1

  private watching = false

  /** Subscribed on first use rather than at import time (avoids an import cycle with the app state). */
  private watch () {
    if (this.watching) return
    this.watching = true
    this.lastVersion = appStore.get().versions.programmes || 0
    // New guide data was imported. What's cached stays on screen and is marked stale; a channel is
    // fetched again when something next asks for it, which is only what's in view. (Dropping the
    // cache instead blanked the guide and re-downloaded every channel ever scrolled past, each time
    // a guide refreshed or a phone came back from the background.)
    appStore.subscribe(() => {
      const v = appStore.get().versions.programmes || 0
      if (v === this.lastVersion) return
      this.lastVersion = v
      if (!this.cache.size) return
      for (const k of this.cache.keys()) this.stale.add(k)
      this.changed()
    })
  }

  subscribe (fn: Listener) {
    this.watch()
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  private changed () {
    this.version++
    this.listeners.forEach((l) => l())
  }

  /** Returns programmes if loaded; otherwise schedules a load and returns undefined. */
  get (key: string): Programme[] | undefined {
    this.watch()
    const hit = this.cache.get(key)
    if (hit) {
      // LRU touch
      hit.used = Date.now()
      this.cache.delete(key)
      this.cache.set(key, hit)
      const old = this.stale.has(key) || hit.used - hit.fetched > KEEPS
      if (old && !this.loading.has(key)) { this.queue.add(key); this.schedule() }
      return hit.list
    }
    if (!this.loading.has(key)) { this.queue.add(key); this.schedule() }
    return undefined
  }

  private schedule () {
    if (this.scheduled) return
    this.scheduled = true
    const run = () => { this.scheduled = false; this.flush() }
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(run); else setTimeout(run, 16)
  }

  private async flush () {
    const keys = [...this.queue].filter((k) => !this.loading.has(k))
    this.queue.clear()
    if (!keys.length) return
    keys.forEach((k) => this.loading.add(k))
    const from = Date.now() - 13 * HOUR
    try {
      // A batch at a time, each shown as it arrives
      for (let i = 0; i < keys.length; i += BATCH) {
        const batch = keys.slice(i, i + BATCH)
        const results = await backend.programmes(batch, from, Date.now() + AHEAD)
        for (const k of batch) {
          this.cache.delete(k)
          const at = Date.now()
          const list = normalize((results[k] ?? []).filter((p) => p.stop > from))
          this.cache.set(k, { list, fetched: at, used: at })
          this.stale.delete(k)
        }
        this.forget()
        this.changed()
      }
    } catch (e) {
      // Offline or the server is restarting: what was shown stays; it is asked for again when next looked at
      console.warn('Could not load guide data:', e)
    } finally {
      keys.forEach((k) => this.loading.delete(k))
    }
  }

  /**
   * Keeps memory bounded. Never what is on the screen: taken away, it would be asked for again at once, for ever.
   * (Unless that is far more than any screen holds: a long list run through in a moment.)
   */
  private forget () {
    const now = Date.now()
    const cap = most()
    for (const [key, k] of this.cache) {
      if (this.cache.size <= cap || (now - k.used < ON_SCREEN && this.cache.size <= cap * 2)) return
      this.cache.delete(key)
      this.stale.delete(key)
    }
  }
}

/** What a guide channel has at that moment, asked of the server: also of one that isn't shown, or further ahead */
export async function programmeAt (key: string, t: number): Promise<Programme | undefined> {
  return findAt((await backend.programmes([key], t, t + 1))[key], t)
}

/** Binary search for the programme airing at `t`. */
export function findAt (list: Programme[] | undefined, t: number): Programme | undefined {
  if (!list?.length) return undefined
  let lo = 0, hi = list.length - 1, idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].start <= t) { idx = mid; lo = mid + 1 } else hi = mid - 1
  }
  if (idx < 0) return undefined
  return list[idx].stop > t ? list[idx] : undefined
}

export function findNext (list: Programme[] | undefined, t: number): Programme | undefined {
  if (!list?.length) return undefined
  return list.find((p) => p.start > t)
}

export const epg = new EpgCache()

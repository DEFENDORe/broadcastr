// EPG cache: loads programmes for just the channels being displayed (from the server),
// batched per animation frame, and keeps them normalized in memory.

import { backend } from '../backend'
import type { Programme } from '@broadcastr/core/types'
import { appStore } from '../app/state'
import { HOUR } from '@broadcastr/core/lib/util'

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
  private cache = new Map<string, Programme[]>()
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
      this.cache.delete(key); this.cache.set(key, hit)
      if (this.stale.has(key) && !this.loading.has(key)) { this.queue.add(key); this.schedule() }
      return hit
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
      for (let i = 0; i < keys.length; i += 400) {
        const batch = keys.slice(i, i + 400)
        const results = await backend.programmes(batch, from, Date.now() + 9 * 24 * HOUR)
        for (const k of batch) {
          this.cache.delete(k)
          this.cache.set(k, normalize((results[k] ?? []).filter((p) => p.stop > from)))
          this.stale.delete(k)
        }
        // Keep memory bounded
        while (this.cache.size > 4000) {
          const oldest = this.cache.keys().next().value!
          this.cache.delete(oldest)
          this.stale.delete(oldest)
        }
        this.changed()
      }
    } catch (e) {
      // Offline or the server is restarting: what was shown stays; it is asked for again when next looked at
      console.warn('Could not load guide data:', e)
    } finally {
      keys.forEach((k) => this.loading.delete(k))
    }
  }

  async load (key: string): Promise<Programme[]> {
    this.watch()
    const hit = this.get(key)
    if (hit) return hit
    return new Promise((resolve) => {
      const off = this.subscribe(() => {
        const h = this.cache.get(key)
        if (h) { off(); resolve(h) }
      })
    })
  }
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

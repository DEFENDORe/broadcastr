// The hooks every page uses: the time, data that is fetched again when it changed, what is remembered.

import { useCallback, useEffect, useState, useSyncExternalStore, useRef, type RefObject } from 'react'
import { epg } from '../guide/epg'
import { appStore } from '../app/state'
import { useStore } from './store'
import { errMsg } from '@broadcastr/core/lib/util'
import { alike } from './alike'

/** Current time, updated every `ms` (shared clock per interval). */
const clocks = new Map<number, { now: number, subs: Set<() => void>, timer?: ReturnType<typeof setInterval> }>()
export function useNow (ms = 30_000) {
  let c = clocks.get(ms)
  if (!c) { c = { now: Date.now(), subs: new Set() }; clocks.set(ms, c) }
  // A clock with nobody watching is stopped: whoever comes next must not get the time it stopped at
  if (!c.timer) c.now = Date.now()
  const clock = c
  return useSyncExternalStore((fn) => {
    clock.subs.add(fn)
    if (!clock.timer) clock.timer = setInterval(() => { clock.now = Date.now(); clock.subs.forEach((s) => s()) }, ms)
    return () => {
      clock.subs.delete(fn)
      if (!clock.subs.size && clock.timer) { clearInterval(clock.timer); clock.timer = undefined }
    }
  }, () => clock.now)
}

export const useEpgVersion = () => useSyncExternalStore((fn) => epg.subscribe(fn), () => epg.version)

/** Version counter for imported tables; changes when the import worker writes data. */
export const useDataVersion = (...tables: string[]) =>
  useStore(appStore, (s) => tables.map((t) => s.versions[t] || 0).join('.'))

/** How large the boxes of some pages were when they were last there */
const sizes = new Map<string, { width: number, height: number }>()

/**
 * How large an element is: 0 by 0 until the browser has said so. `as`: a page's own box, which begins as it was the
 * last time. What is in it is then drawn once, where it was drawn for no size at first and then all over again.
 */
export function useElementSize (ref: RefObject<HTMLElement | null>, as?: string) {
  const [size, setSize] = useState(() => (as && sizes.get(as)) || { width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect
      if (as && r.width) sizes.set(as, { width: r.width, height: r.height })
      setSize((s) => (s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, as])
  return size
}

/** The last try came to nothing: why, in words, and asking again */
export interface Failure { why: string, again: () => void }

/**
 * Async data with cancellation; re-runs when deps change. Keeps previous data while loading, and also when it
 * fails: a page whose list may then be another one's looks at the third value, which is there until the next try.
 */
export function useAsync<T> (fn: () => Promise<T>, deps: unknown[], initial: T): [T, boolean, Failure | null] {
  const [state, setState] = useState<{ data: T, loading: boolean, failed: Failure | null }>(
    { data: initial, loading: true, failed: null }
  )
  const [tries, setTries] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const id = ++seq.current
    setState((s) => ({ ...s, loading: true, failed: null }))
    fn().then((data) => { if (id === seq.current) setState({ data, loading: false, failed: null }) })
      .catch((e) => {
        console.error(e)
        if (id !== seq.current) return
        const failed = { why: errMsg(e), again: () => setTries((n) => n + 1) }
        setState((s) => ({ ...s, loading: false, failed }))
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tries])
  return [state.data, state.loading, state.failed]
}

/**
 * useAsync for what a page shows for as long as it is open: asked again whenever `version` (useDataVersion) moves,
 * and the same object as before when the answer is the same, so that nothing which depends on it starts anew.
 */
export function useFollowed<T> (fn: () => Promise<T>, deps: unknown[], version: string, initial: T) {
  const last = useRef(initial)
  return useAsync(async () => {
    const now = await fn()
    if (!alike(last.current, now)) last.current = now
    return last.current
  }, [...deps, version], initial)
}

export const useMediaQuery = (q: string) => useSyncExternalStore(
  (fn) => {
    const m = matchMedia(q)
    m.addEventListener('change', fn)
    return () => m.removeEventListener('change', fn)
  },
  () => matchMedia(q).matches,
)

/**
 * useState that survives leaving the page and coming back. `local` keeps it across app restarts
 * (choices like sort order); otherwise it lasts for the session (search text, today's picks).
 */
export function useSticky<T> (key: string, initial: T, local = false): [T, (v: T | ((prev: T) => T)) => void] {
  const store = () => { try { return local ? localStorage : sessionStorage } catch { return null } }
  const [v, setV] = useState<T>(() => {
    try {
      const raw = store()?.getItem('bcr.' + key)
      return raw == null ? initial : JSON.parse(raw) as T
    } catch {
      return initial
    }
  })
  const set = useCallback((n: T | ((prev: T) => T)) => {
    setV((prev) => {
      const next = typeof n === 'function' ? (n as (p: T) => T)(prev) : n
      try { store()?.setItem('bcr.' + key, JSON.stringify(next)) } catch { /* storage off or full */ }
      return next
    })
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return [v, set]
}

// Tiny reactive store (no dependencies). Components subscribe to slices with useStore.

import { useSyncExternalStore, useRef, useCallback } from 'react'

export interface Store<T> {
  get: () => T
  set: (patch: Partial<T> | ((s: T) => Partial<T>)) => void
  subscribe: (fn: () => void) => () => void
}

export function createStore<T extends object> (initial: T): Store<T> {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set: (patch) => {
      const p = typeof patch === 'function' ? patch(state) : patch
      // Nothing actually different (the player reports its position twice a second, paused or not):
      // don't wake every subscriber for it
      let same = true
      for (const k in p) if (!Object.is(p[k], state[k])) { same = false; break }
      if (same) return
      state = { ...state, ...p }
      listeners.forEach((l) => l())
    },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

/** Plain objects and arrays are compared by what's in them; anything else (a Map, a Set, a Date) has
 *  no own keys, so two different ones would look the same: those only match when they are the same object */
const plain = (o: object) => Array.isArray(o) || Object.getPrototypeOf(o) === Object.prototype
const shallowEqual = (a: unknown, b: unknown) => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (!plain(a) || !plain(b)) return false
  const ka = Object.keys(a); const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => Object.is((a as any)[k], (b as any)[k]))
}

/** Subscribe to a derived slice; re-renders only when the slice changes (shallow compare). */
export function useStore<T, S> (store: Store<T>, selector: (s: T) => S): S {
  const last = useRef<{ s: S } | null>(null)
  const get = useCallback(() => {
    const next = selector(store.get())
    if (last.current && shallowEqual(last.current.s, next)) return last.current.s
    last.current = { s: next }
    return next
  }, [store, selector])
  return useSyncExternalStore(store.subscribe, get, get)
}

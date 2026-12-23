// Pages that are loaded when they are first opened, and fetched in the background right after start-up. One that is
// here already is drawn at once; without that React shows the spinner for at least 300 ms the first time.

import { lazy } from 'react'

type ComponentType<P> = (props: P) => any

const loaders: (() => Promise<unknown>)[] = []
const again: (() => void)[] = []

export function lazyView<P extends object> (load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let Loaded: ComponentType<P> | null = null
  let promise: Promise<ComponentType<P>> | null = null
  const get = () => (promise ??= load().then((c) => (Loaded = c), (e) => {
    // (not remembered: a connection that was gone for a moment would keep the page shut for good)
    promise = null
    throw e
  }))
  const make = () => lazy(() => get().then((c) => ({ default: c })))
  let Lazy = make()
  loaders.push(get)
  again.push(() => { if (!Loaded) Lazy = make() })
  return function View (props: P) {
    const C = (Loaded ?? Lazy) as ComponentType<any>
    return <C {...props} />
  }
}

/** React remembers a page that didn't load as one that never will: those are asked for anew the next time */
export const retryViews = () => { for (const f of again) f() }

/** Fetches the other pages while the browser is idle */
export function preloadViews () {
  const idle = (window as any).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1200))
  idle(() => { for (const l of loaders) l().catch(() => undefined) })
}

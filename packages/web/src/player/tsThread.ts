// The page's one background thread for taking MPEG-TS apart (tsWorker.ts): started before anything plays, and used
// once it has said that it is there. A browser that won't start it does without.

import type { FromWorker } from './tsWords'

/** It gets this long (ms) to start: what is to be played waits for it no longer than that */
const PATIENCE = 1500

let worker: Worker | null = null
let there = false
let starting: Promise<void> | null = null

/** The thread, if there is one that works */
export const thread = () => (there ? worker : null)

export function dropThread () {
  worker?.terminate()
  worker = null
  there = false
}

/** Starts it, once. Resolves when it is there, or when it isn't going to be. */
export const startThread = () => starting ??= new Promise<void>((done) => {
  setTimeout(done, PATIENCE)
  try {
    const w = worker = new Worker(new URL(`assets/tsWorker.js?v=${__BUILD_ID__}`, document.baseURI))
    w.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => {
      if ('ready' in data && worker === w) { there = true; done() }
    })
    w.addEventListener('error', () => { if (worker === w && !there) dropThread(); done() })
  } catch { done() }
})

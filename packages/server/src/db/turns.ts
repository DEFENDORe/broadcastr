// Whose turn it is to write to the database. An import writes in a thread of its own, a little at a time, and only one
// may write at once: whatever the main thread wants to write meanwhile waits, and the whole server with it. It asks
// again further and further apart, a tenth of a second in the end, so a short pause between two writes of the import
// was mostly missed. Here the main thread says that it waits, and the import lets it go first.

import { getEnvironmentData, isMainThread, setEnvironmentData } from 'node:worker_threads'
import { setTimeout as sleep } from 'node:timers/promises'

const KEY = 'broadcastr:waiting'
/** How many writes of the main thread wait or are under way. The threads share it: a new one is handed it. */
const waiting = getEnvironmentData(KEY) as Int32Array | undefined ?? new Int32Array(new SharedArrayBuffer(4))
if (isMainThread) setEnvironmentData(KEY, waiting)

/** Does a write, and says so to the imports meanwhile */
export const writing: <T>(write: () => T) => T = !isMainThread ? (write) => write() : (write) => {
  Atomics.add(waiting, 0, 1)
  try { return write() } finally { Atomics.sub(waiting, 0, 1) }
}

/** For how long at most the others are let go first (ms): longer than it takes them to ask again */
const PATIENCE = 250

/** Between two writes of something that has a great many: a moment for everybody else, and for who waits already */
export async function letOthers () {
  const until = performance.now() + PATIENCE
  do await sleep(1); while (Atomics.load(waiting, 0) > 0 && performance.now() < until)
}

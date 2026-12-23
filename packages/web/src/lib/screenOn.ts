// Keeping the screen on while something plays, where no app around the page does it (shell.keepAwake): the
// browser's own screen wake lock.
//
// A phone's browser keeps the screen on by itself only while a video plays with its sound on. Muted, as a phone
// often is beside the TV it keeps in step with, or standing still while it gets in step, it goes dark after the
// usual half a minute. A browser lets go of the lock whenever the page is hidden, so it is asked for again when
// the page is back. Browsers offer it only on https or on the server's own computer: elsewhere there is nothing
// to ask, and this does nothing.

interface Lock { release: () => Promise<void>, addEventListener: (type: 'release', fn: () => void) => void }
const locks = (navigator as { wakeLock?: { request: (type: 'screen') => Promise<Lock> } }).wakeLock

let wanted = false
let lock: Lock | null = null
let asking = false

async function ask () {
  if (!locks || !wanted || lock || asking || document.visibilityState !== 'visible') return
  asking = true
  try {
    const got = await locks.request('screen')
    got.addEventListener('release', () => { if (lock === got) lock = null })
    if (wanted) lock = got
    else void got.release()
  } catch {
    // Refused (the battery is low, the page isn't in front): then the browser's own rules stand
  } finally {
    asking = false
  }
}

export function keepScreenOn (on: boolean) {
  wanted = on
  if (on) { void ask(); return }
  void lock?.release().catch(() => undefined)
  lock = null
}

document.addEventListener('visibilitychange', () => void ask())

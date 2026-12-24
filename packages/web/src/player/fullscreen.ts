// Full screen: in and out of it, and noticing when the browser left it by itself.

import { useState, useEffect } from 'react'
import { shell, tvScreen } from '../shell/shell'
import { unlockOrientation, lockLandscape } from '../ui/PhoneOrientation'
import { isCouch } from '../input/couch'
import { leaveFull, player, smallMode } from './controller'
import { playerStore } from './state'

/** Full screen means the whole screen (the OS / browser full-screen mode), not just a bigger player. */
export function toggleFull (variant: string) {
  // On a TV the app already has the whole screen (and the browser's own full-screen mode would
  // undo tv.html's enlarging)
  if (shell?.tv || tvScreen) {
    if (variant === 'full') leaveFull(); else player.setMode('full')
    return
  }
  if (variant === 'full' || document.fullscreenElement) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined)
    leaveFull()
    unlockOrientation()
  } else {
    player.setMode('full')
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(lockLandscape, () => undefined)
  }
}
/** What plays here, full screen: for a button anywhere that says so. The stream goes on as it is. */
export function showFull () {
  // (with a controller the window is as big as it is meant to be)
  if (isCouch() || document.fullscreenElement) player.setMode('full')
  else toggleFull('dock')
}
export const toggleBrowserFullscreen = () => {
  const full = shell?.tv || tvScreen ? playerStore.get().mode === 'full' : !!document.fullscreenElement
  toggleFull(full ? 'full' : 'dock')
}

// Leaving full screen with Esc (or the OS) brings the player back to normal size too
if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', () => {
    // (in the TV layout that is the window's business: the player stays as it is, and Back closes it)
    if (!document.fullscreenElement && playerStore.get().mode === 'full' && !isCouch()) player.setMode(smallMode())
  })
}

export function useFullscreen () {
  const [fs, setFs] = useState(!!document.fullscreenElement)
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  return fs
}

/**
 * The full-screen player is what is in front: no dialog and no on-screen keyboard over it (a PIN asked for over the
 * picture, a question about a recording), which have the keys and buttons then. Its own panels are part of it.
 */
export function fullPlayerOnTop (): boolean {
  const full = document.querySelector('.player-frame.full')
  if (!full) return false
  const scopes = document.querySelectorAll('[data-nav-scope]')
  const top = scopes[scopes.length - 1]
  return !top || top === full || full.contains(top)
}

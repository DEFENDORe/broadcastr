// Full screen: in and out of it, and noticing when the browser left it by itself.

import { useState, useEffect } from 'react'
import { onScreenChange, screenDoc, shell, tvScreen } from '../shell/shell'
import { unlockOrientation, lockLandscape } from '../ui/PhoneOrientation'
import { isCouch } from '../input/couch'
import { leaveFull, player, smallMode } from './controller'
import { fillScreen, leaveScreen } from './pictureScreen'
import { playerStore } from './state'

/**
 * Full screen means the whole screen (the OS / browser full-screen mode), not just a bigger player. Made small
 * again, the browser's full screen is left only if it was entered for the picture (pictureScreen.ts); `whole`:
 * the button that is for the screen itself, which leaves it whoever entered it.
 */
export function toggleFull (variant: string, whole = false) {
  // A TV app already has the whole screen
  if (shell && (shell.tv || tvScreen)) {
    if (variant === 'full') leaveFull(); else player.setMode('full')
    return
  }
  if (variant === 'full') {
    // (the TV layout keeps the screen: there it is only the picture that gets smaller)
    leaveScreen(whole && !isCouch())
    leaveFull()
    unlockOrientation()
  } else {
    player.setMode('full')
    fillScreen(lockLandscape)
  }
}
/** What plays here, full screen: for a button anywhere that says so. The stream goes on as it is. */
export function showFull () {
  // (with a controller the window is as big as it is meant to be)
  if (isCouch() || screenDoc.fullscreenElement) player.setMode('full')
  else toggleFull('dock')
}
export const toggleBrowserFullscreen = () => {
  // (the key is for the screen itself: out of the browser's full screen whoever entered it)
  toggleFull(playerStore.get().mode === 'full' ? 'full' : 'dock', true)
}

// Leaving full screen with Esc (or the OS) brings the player back to normal size too
if (typeof document !== 'undefined') {
  onScreenChange(() => {
    // (in the TV layout that is the window's business: the player stays as it is, and Back closes it)
    if (!screenDoc.fullscreenElement && playerStore.get().mode === 'full' && !isCouch()) player.setMode(smallMode())
  })
}

export function useFullscreen () {
  const [fs, setFs] = useState(!!screenDoc.fullscreenElement)
  useEffect(() => onScreenChange(() => setFs(!!screenDoc.fullscreenElement)), [])
  return fs
}

/** A dialog, a question or a menu is open over the page (or over the picture): the keys are for that */
export function dialogOnTop (): boolean {
  const scopes = document.querySelectorAll('[data-nav-scope]')
  const top = scopes[scopes.length - 1]
  return !!top && !top.closest('.player-frame')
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

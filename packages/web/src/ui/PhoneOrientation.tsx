// Phones: portrait for the app, landscape for full-screen video (like the YouTube app).
//
// iPhones don't let web apps lock the screen rotation (and Android only in some cases), so the app
// does it by behaviour:
//
//   upright, full screen     the player is drawn turned on its side (CSS), so it is landscape whether or
//                            not the phone's rotation lock is on; you turn the phone to watch
//   sideways, playing        whatever player is on the page (docked or the small bar) covers the screen
//                            where it is. Nothing is rebuilt and the video isn't moved, so turning the
//                            phone back and forth can't upset it
//   upright again            full screen ends; you're back where you were
//   sideways, nothing on     a "turn your phone upright" screen covers the squashed layout, unless somebody says to
//                            go on like this (a phone in a mount, or one that can't be turned)
//
// Tablets and computers aren't affected.

import { useEffect, useRef, useState } from 'react'
import { player, smallMode } from '../player/controller'
import { playerStore, usePlayer } from '../player/state'
import { useMediaQuery } from '../lib/hooks'
import { Icon } from './Icon'
import { screenDoc } from '../shell/shell'

/** A phone held sideways (short and touch-first; tablets are taller than this even in landscape) */
const PHONE_LANDSCAPE = '(orientation: landscape) and (pointer: coarse) and (max-height: 540px)'
/** A phone held upright */
const PHONE_PORTRAIT = '(orientation: portrait) and (pointer: coarse) and (max-width: 540px)'
/** The phone layout (tabs along the bottom): narrow screens, and phones whichever way they're held */
export const PHONE_LAYOUT = '(max-width: 900px), ' + PHONE_LANDSCAPE

const AS_IS = 'bcr.sideways'

export const usePhoneSideways = () => useMediaQuery(PHONE_LANDSCAPE)

/** Is the full-screen player drawn turned on its side right now (phone upright)? Pointer maths needs to know. */
export const playerTurned = () => matchMedia(PHONE_PORTRAIT).matches

export function PhoneOrientation () {
  const sideways = usePhoneSideways()
  const playing = usePlayer((s) => !!s.item)
  const was = useRef(sideways)
  // (for as long as the app is open: asked again each time, it would be in the way each time)
  const [asIs, setAsIs] = useState(() => sessionStorage.getItem(AS_IS) === '1')

  useEffect(() => {
    // Upright again: full screen was for watching sideways, so it ends (the browser's own full screen,
    // on Android, has its own way out and is left alone)
    if (was.current && !sideways && playerStore.get().mode === 'full' && !screenDoc.fullscreenElement) {
      player.setMode(smallMode())
    }
    was.current = sideways
  }, [sideways])

  // For the stylesheet: everything but the player gets out of the way while watching sideways
  useEffect(() => {
    document.documentElement.classList.toggle('phone-sideways-playing', sideways && playing)
    return () => document.documentElement.classList.remove('phone-sideways-playing')
  }, [sideways, playing])

  if (!sideways || playing || asIs) return null
  return (
    <div className="rotate-hint" role="dialog" aria-label="Turn your phone upright">
      <div className="rotate-phone"><Icon name="tv" size={26} /></div>
      <b>Turn your phone upright</b>
      <span>The app is made for a phone held upright. Play something and turn sideways to watch full screen.</span>
      <button className="btn ghost" onClick={() => { sessionStorage.setItem(AS_IS, '1'); setAsIs(true) }}>
        Use it like this anyway
      </button>
    </div>
  )
}

/**
 * Android: going full screen from portrait turns the screen to landscape (iPhones can't; the player is drawn
 * turned instead)
 */
export function lockLandscape () {
  const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }
  if (matchMedia('(pointer: coarse)').matches && o?.lock) o.lock('landscape').catch(() => undefined)
}
export function unlockOrientation () {
  try { (screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.() } catch { /* not locked */ }
}

// What this browser can play video with.

/** Classic Media Source Extensions, which mpegts.js needs. iPhone Safari only has Apple's
 *  ManagedMediaSource, so on an iPhone this is false and the server sends HLS instead. */
export const hasMse = () => typeof window !== 'undefined' && 'MediaSource' in window

/** Safari, which can send its picture to a TV (airplay.tsx) */
export const canAirplay = () => typeof window !== 'undefined' && 'WebKitPlaybackTargetAvailabilityEvent' in window

/** A Mac or an iPad plays as an iPhone does, while its picture is for a TV */
let asApple = false
export function playAsApple (yes: boolean) { asApple = yes }

/** Plays HLS itself but has no MSE (iPhone): native HLS is the way to play everything */
export const nativeHlsOnly = () => {
  if (typeof document === 'undefined' || (hasMse() && !asApple)) return false
  try {
    return document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''
  } catch {
    return false
  }
}

/** iPhones and iPads (an iPad says it is a Mac, but a Mac has no touch screen) */
export const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)

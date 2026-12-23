// What this browser can play video with.

/** Classic Media Source Extensions, which mpegts.js needs. iPhone Safari only has Apple's
 *  ManagedMediaSource, so on an iPhone this is false and the server sends HLS instead. */
export const hasMse = () => typeof window !== 'undefined' && 'MediaSource' in window

/** Plays HLS itself but has no MSE (iPhone): native HLS is the way to play everything */
export const nativeHlsOnly = () => {
  if (typeof document === 'undefined' || hasMse()) return false
  try {
    return document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''
  } catch {
    return false
  }
}

/** iPhones and iPads (an iPad says it is a Mac, but a Mac has no touch screen) */
export const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)

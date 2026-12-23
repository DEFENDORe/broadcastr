// A film the server only repackaged may be one this device won't draw: the stream's details arrive, then nothing,
// and no error. A picture that can be shown comes within a few seconds of them, so after a while without one it has
// to be played another way. Each place in such a film is a stream of its own with its own time: skipped on in the
// very moment it was looked at, a film that plays well was taken for one of those, and converted from then on.

/** Calls `never` when the details of a stream were there for `wait` ms and no picture. Returns what stops it. */
export function whenNoPicture (video: EventTarget, wait: number, never: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const details = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { stop(); never() }, wait)
  }
  const anew = () => clearTimeout(timer)
  // (a first picture is the answer, for all of the film)
  const stop = () => {
    clearTimeout(timer)
    video.removeEventListener('loadedmetadata', details)
    video.removeEventListener('emptied', anew)
    video.removeEventListener('loadeddata', stop)
  }
  video.addEventListener('loadedmetadata', details)
  video.addEventListener('emptied', anew)
  video.addEventListener('loadeddata', stop)
  return stop
}

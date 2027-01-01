// Picture in picture: the browser's floating window, and what is shown in the player's place meanwhile.

import { createStore, useStore } from '../lib/store'
import { toast } from '../app/state'
import { Icon } from '../ui/Icon'
import { player } from './controller'
import { playerStore } from './state'
import { placeVideo, parking } from './place'
import { isCouch } from '../input/couch'
import { screenDoc } from '../shell/shell'

/** Picture in picture: while it's on, the video stays parked off-page (moving it would end PiP)
 *  and the frames show a small "PiP" tile in its place. `n` bumps to make a frame re-adopt it. */
export const pipStore = createStore({ on: false, n: 0 })

/** With nothing playing for this long (ms), the floating window goes */
const CLOSED_FOR = 1500

export const usePip = () => useStore(pipStore, (s) => s.on)
type PipVideo = HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }
type PipDoc = Document & {
  pictureInPictureEnabled?: boolean
  pictureInPictureElement?: Element | null
  exitPictureInPicture?: () => Promise<void>
}
export const pipSupported = () => typeof document !== 'undefined' && !!(document as PipDoc).pictureInPictureEnabled
let pipWired = false
export function wirePip () {
  if (pipWired) return
  pipWired = true
  const v = player.video
  v.addEventListener('enterpictureinpicture', () => {
    pipStore.set({ on: true, n: pipStore.get().n })
    // Watching in the floating window: shrink the app's own player so you can browse
    if (playerStore.get().mode === 'full') {
      if (screenDoc.fullscreenElement && !isCouch()) screenDoc.exitFullscreen().catch(() => undefined)
      player.setMode('mini')
    }
  })
  v.addEventListener('leavepictureinpicture', () => pipStore.set({ on: false, n: pipStore.get().n + 1 }))
  // Full screen, however it was asked for, is for watching it here: the picture comes back from its window
  let { mode, item } = playerStore.get()
  let closing: ReturnType<typeof setTimeout> | undefined
  playerStore.subscribe(() => {
    const was = mode
    mode = playerStore.get().mode
    if (mode === 'full' && was !== 'full') endPip()
    // The video was closed: an empty window isn't left floating. Not at once, as the next thing may be on its way.
    const had = item
    item = playerStore.get().item
    if (item) { clearTimeout(closing); closing = undefined }
    else if (had) closing = setTimeout(() => { if (!playerStore.get().item) endPip() }, CLOSED_FOR)
  })
}

/** Closes the floating window, and the picture is back in the player. False when there was none. */
function endPip () {
  const d = document as PipDoc
  if (!d.pictureInPictureElement) return false
  d.exitPictureInPicture?.().catch(() => undefined)
  return true
}

export function togglePip () {
  const v = player.video as PipVideo
  if (endPip()) return
  if (!playerStore.get().item || !v.requestPictureInPicture) return
  wirePip()
  // Park it first: the app's frames can then come and go without ending picture in picture
  placeVideo(parking(), v)
  v.requestPictureInPicture().catch(() => {
    pipStore.set({ on: false, n: pipStore.get().n + 1 }) // put it back in the player
    toast("Picture in picture isn't available for this stream.", 'error')
  })
}

/** Into the floating window, and back out of it */
export function PipButton ({ className, size }: { className: string, size?: number }) {
  const on = usePip()
  if (!pipSupported()) return null
  return (
    <button
      className={className + (on ? ' on' : '')}
      onClick={() => togglePip()}
      aria-label={on ? 'Exit picture in picture' : 'Picture in picture'}
      title={on
        ? 'Bring the picture back from its floating window (P)'
        : 'Picture in picture (P): a small window that floats over your other apps'}
    >
      <Icon name="pip" size={size} />
    </button>
  )
}

/** Shown where the picture would be while it plays in the floating window */
export function PipCard () {
  return (
    <div className="pip-card">
      <Icon name="pip" size={30} />
      <span className="pip-label">PiP</span>
      <button
        title="Close the floating window and show the picture here again"
        className="btn small ghost"
        onClick={() => togglePip()}
      >
        Bring it back
      </button>
    </div>
  )
}

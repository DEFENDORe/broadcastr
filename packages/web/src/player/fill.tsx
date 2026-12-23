// Phones full screen: the whole picture, or zoomed to fill the screen.

import { createStore, useStore } from '../lib/store'
import { Icon } from '../ui/Icon'

/**
 * Phones full screen: Fit (the whole picture, clear of the camera island) or Zoom to fill (edge to edge, trims
 * the top and bottom)
 */
const savedFit = (() => { try { return localStorage.getItem('bcr.videoFill') === '1' } catch { return false } })()
export const fillStore = createStore({ fill: savedFit })
export const setFill = (fill: boolean) => { if (fill !== fillStore.get().fill) toggleFill() }
const toggleFill = () => {
  const fill = !fillStore.get().fill
  fillStore.set({ fill })
  try { localStorage.setItem('bcr.videoFill', fill ? '1' : '0') } catch { /* storage off */ }
}
/** A phone (touch, small screen): picture in picture isn't the useful button there, fit / fill is */
export const isPhone = () => matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 600

/** How far apart two fingers are */
export const spread = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

/** Phones: Fit or Zoom to fill (a pinch does the same: out to zoom, in to fit) */
export function FillButton () {
  const fill = useStore(fillStore, (s) => s.fill)
  return (
    <button className={'pbtn' + (fill ? ' on' : '')} onClick={toggleFill} aria-pressed={fill}
      aria-label={fill ? 'Fit the picture' : 'Zoom to fill'}
      title={fill
        ? 'Fit: show the whole picture, with bars if its shape differs from the screen'
        : 'Zoom to fill: fill the screen edge to edge, cropping a little'}>
      <Icon name={fill ? 'fit' : 'fill'} />
    </button>
  )
}

// Scrolling for the keyboard and controllers: the list slides to where it is going, and several
// quick presses run together into one movement instead of a row of jerks.
//
// `glide` sets where a box should end up; every frame moves it part of the remaining way. The
// highlight asks `remaining` how far a box still has to go, so it can go straight to where the
// item will be and wait there while the list slides in under it.

import { isCalm, seenSlow } from '../lib/light'
import { SlowScreen } from '../lib/slowScreen'
import { partOfWay } from './ease'
import { toast } from '../app/state'
import { tellPage } from '../app/tells'

interface Trip {
  left: number
  top: number
  /** where we last put it: anywhere else, and someone else is scrolling */
  atLeft: number
  atTop: number
}

const trips = new Map<Element, Trip>()
let frame = 0
let last = 0
const screen = new SlowScreen()

const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max))

export function glide (box: Element, to: { left?: number, top?: number }) {
  const trip = trips.get(box)
  const left = clamp(to.left ?? trip?.left ?? box.scrollLeft, box.scrollWidth - box.clientWidth)
  const top = clamp(to.top ?? trip?.top ?? box.scrollTop, box.scrollHeight - box.clientHeight)
  if (isCalm() || document.hidden) {
    trips.delete(box)
    box.scrollLeft = left
    box.scrollTop = top
    return
  }
  if (Math.abs(left - box.scrollLeft) < 1 && Math.abs(top - box.scrollTop) < 1) { trips.delete(box); return }
  trips.set(box, { left, top, atLeft: trip?.atLeft ?? box.scrollLeft, atTop: trip?.atTop ?? box.scrollTop })
  if (!frame) { last = performance.now(); frame = requestAnimationFrame(step) }
}

function step (now: number) {
  screen.frame(now - last)
  const part = partOfWay(now - last)
  last = now
  for (const [box, trip] of trips) {
    // The wheel, a finger or the page moved it meanwhile: theirs wins
    const taken = Math.abs(box.scrollLeft - trip.atLeft) > 2 || Math.abs(box.scrollTop - trip.atTop) > 2
    if (taken || !box.isConnected) { trips.delete(box); continue }
    const dx = trip.left - trip.atLeft
    const dy = trip.top - trip.atTop
    if (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6) {
      box.scrollLeft = trip.left
      box.scrollTop = trip.top
      trips.delete(box)
      continue
    }
    // (our own running position: the browser rounds what it is given, and rounding adds up)
    trip.atLeft += dx * part
    trip.atTop += dy * part
    box.scrollLeft = trip.atLeft
    box.scrollTop = trip.atTop
  }
  frame = trips.size ? requestAnimationFrame(step) : 0
  if (!frame && screen.end() && seenSlow()) {
    tellPage('is slow at drawing', 'simple graphics are on from now on')
    toast('This device is slow at drawing, so animations are off now. You can change that in Settings → General.')
  }
}

/** Where a box is heading (where it is, when it isn't moving) */
export const headingTo = (box: Element) => trips.get(box) ?? { left: box.scrollLeft, top: box.scrollTop }

/** How far everything around an element still has to slide */
export function remaining (el: Element): { x: number, y: number } {
  let x = 0
  let y = 0
  for (const [box, trip] of trips) {
    if (box === el || !box.contains(el)) continue
    x += trip.left - box.scrollLeft
    y += trip.top - box.scrollTop
  }
  return { x, y }
}

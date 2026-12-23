// The highlight: the ring that shows where you are with the keyboard or a controller.
//
// It is one element floating above the whole page, not an outline on each control. So nothing can
// cut it off (an outline is clipped by every list it sits in), it looks the same everywhere, and
// it travels from one control to the next, which is how the eye keeps up on a TV.
//
// It only ever draws what the focus already is (document.activeElement); moving the focus is
// spatial.ts's job. Where the thing to ring isn't the focused element itself (a poster inside its
// card, the programme in the guide), `target` says so.

import { isCalm, isLight } from '../lib/light'
import { remaining } from './glide'

interface Box { x: number, y: number, w: number, h: number, r: number }

const root = document.documentElement
const active = () => root.classList.contains('keys') || root.classList.contains('gamepad')
/** Time (ms) to cover about two thirds of the way to the next control */
const EASE = 34
/** Room between a control and the ring round it */
const GAP = 4

/** Frames without anything changing before it stops looking every frame */
const STILL = 20
/** …on a light device, where nothing slides: once more is enough */
const STILL_LIGHT = 2
const enough = () => (isLight() ? STILL_LIGHT : STILL)
/** …and how often (ms) it looks from then on, for what moves without the focus or a scroll saying so */
const GLANCE = 150

let ring: HTMLElement | null = null
let frame = 0
let glance: ReturnType<typeof setTimeout> | undefined
let still = 0
let last = 0
let at: Box | null = null
let was: Element | null = null
/** A nudge (at the end of a list) or a dip (a press), fading out */
let nudge = { x: 0, y: 0 }
let dip = 0
let missing = 0

/**
 * Is there to be no ring at all? (Not the same as having nothing to point at for a moment.) The
 * picture needs no frame, nor does a page of text. And the player covers the page before it has
 * taken the focus: what still has it is behind the video, and a ring there would lie over the film.
 */
function unwanted (a: Element | null): boolean {
  if (a?.matches('.player-frame.full, .player-frame.sideways, .settings-panel')) return true
  return !a?.closest('[data-nav-scope]') && !!document.querySelector('.player-frame.full')
}

/** What to draw the ring round, and how much room to leave. Null: nothing to point at just now. */
function target (): { el: HTMLElement, gap: number, within?: DOMRect } | null {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body || a === root) return null
  if (a.classList.contains('guide')) {
    const cell = a.querySelector<HTMLElement>('.g-prog.focused')
    const grid = a.querySelector<HTMLElement>('.g-hscroll')
    if (!cell || !grid) return null
    // Only the part that shows: a long programme runs on under the channel names and off the edge
    const g = grid.getBoundingClientRect()
    const box = a.getBoundingClientRect()
    const names = a.querySelector('.g-corner')?.getBoundingClientRect()
    const left = names ? names.right : g.left
    const top = names ? names.bottom : box.top
    const right = Math.min(g.right, box.left + a.clientWidth)
    return { el: cell, gap: -1, within: new DOMRect(left, top, right - left, box.top + a.clientHeight - top) }
  }
  const poster = a.matches('.card, .continue-play, .shelf-item') ? a.querySelector<HTMLElement>('.poster') : null
  // (under a title being continued runs its progress: the ring keeps clear of it)
  if (poster) return { el: poster, gap: a.classList.contains('continue-play') ? 0 : GAP }
  const box = a.closest<HTMLElement>('.sfield, .jump')
  if (box && a instanceof HTMLInputElement) return { el: box, gap: GAP }
  // A setting is one line with one thing to change: the whole line is lit, not the small switch at its end
  const row = a.closest<HTMLElement>('.set-row')
  if (row && row.querySelectorAll('button, input, select, a[href]').length === 1 && root.classList.contains('couch')) {
    return { el: row, gap: 0 }
  }
  const check = a.closest<HTMLElement>('label.check')
  if (check) return { el: check, gap: GAP }
  if (a instanceof HTMLInputElement) {
    // Controls drawn by something beside them: a switch, the player's timeline
    const track = a.parentElement?.querySelector<HTMLElement>('.switch-track, .ptl-rail')
    if (track) return { el: track, gap: track.classList.contains('ptl-rail') ? 7 : GAP }
  }
  // Rows that run the width of their list: the ring sits just inside them
  if (a.matches(
    '.group-item, .ch-row, .title-row, .rail-item, .settings-tab, .sh-row, .nav-picker-item, .sheet-line, .player-frame.dock'
  )) {
    return { el: a, gap: -2 }
  }
  return { el: a, gap: GAP }
}

function measure (): Box | null {
  const t = target()
  if (!t) return null
  const r = t.el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return null
  const to = remaining(t.el)
  let x = r.left - to.x
  let y = r.top - to.y
  let right = x + r.width
  let bottom = y + r.height
  if (t.within) {
    x = Math.max(x, t.within.left)
    y = Math.max(y, t.within.top)
    right = Math.min(right, t.within.right)
    bottom = Math.min(bottom, t.within.bottom)
    if (right - x < 4 || bottom - y < 4) return null
  }
  const w = right - x + t.gap * 2
  const h = bottom - y + t.gap * 2
  const round = parseFloat(getComputedStyle(t.el).borderTopLeftRadius) || 0
  return { x: x - t.gap, y: y - t.gap, w, h, r: Math.min(Math.max(6, round + t.gap), w / 2, h / 2) }
}

function draw (now: number) {
  frame = 0
  if (!active()) { hide(); return }
  const took = Math.min(Math.max(now - last, 0), 50)
  const part = isCalm() ? 1 : 1 - Math.exp(-took / EASE)
  const fade = isCalm() ? 0 : Math.exp(-took / 60)
  last = now
  if (unwanted(document.activeElement)) {
    hide()
    rest()
    return
  }
  const to = measure()
  still++
  if (!to) {
    // A list that is being redrawn has nothing to point at for a frame or two: hold still
    if (++missing > (isLight() ? 2 : 12) && ring) { ring.classList.remove('on'); at = null }
  } else {
    missing = 0
    if (!ring) {
      ring = document.createElement('div')
      ring.className = 'nav-ring'
      ring.setAttribute('aria-hidden', 'true')
      document.body.appendChild(ring)
    }
    const el = document.activeElement
    if (!at) { at = { ...to }; still = 0 }
    for (const k of ['x', 'y', 'w', 'h', 'r'] as const) {
      if (at[k] === to[k]) continue
      still = 0
      at[k] += (to[k] - at[k]) * part
      if (Math.abs(to[k] - at[k]) < 0.3) at[k] = to[k]
    }
    if (el !== was) {
      was = el
      dip = 0
      still = 0
    }
    if (nudge.x || nudge.y || dip) still = 0
    const s = ring.style
    const inset = dip
    s.transform = `translate3d(${(at.x + nudge.x + inset).toFixed(2)}px, ${(at.y + nudge.y + inset).toFixed(2)}px, 0)`
    s.width = Math.max(0, at.w - inset * 2).toFixed(2) + 'px'
    s.height = Math.max(0, at.h - inset * 2).toFixed(2) + 'px'
    s.borderRadius = at.r.toFixed(1) + 'px'
    ring.classList.add('on')
    nudge = { x: Math.abs(nudge.x) < 0.2 ? 0 : nudge.x * fade, y: Math.abs(nudge.y) < 0.2 ? 0 : nudge.y * fade }
    dip = dip < 0.2 ? 0 : dip * fade
  }
  // Nothing has moved for a while (a film is on, or nobody is touching anything): measuring the
  // page sixty times a second for that would only take time away from the picture
  if (still < enough() || (missing && isLight() && ring?.classList.contains('on'))) frame = requestAnimationFrame(draw)
  else rest()
}

/** Only a look now and then, until something stirs */
function rest () {
  clearTimeout(glance)
  glance = setTimeout(look, GLANCE)
}

/** Between presses: has what the ring is on moved, or gone? */
function look () {
  glance = undefined
  last = performance.now()
  still = enough() - 1
  frame = requestAnimationFrame(draw)
}

/** Gone at once, not faded out: whatever it was on is no longer there to be pointed at */
function hide () {
  if (ring?.classList.contains('on')) {
    ring.style.transition = 'none'
    ring.classList.remove('on')
    void ring.offsetWidth
    ring.style.transition = ''
  }
  at = null
  was = null
  still = 0
}

/** Start following the focus (the keyboard or a controller has just been used) */
export function wakeHighlight () {
  still = 0
  if (frame) return
  clearTimeout(glance)
  glance = undefined
  last = performance.now()
  frame = requestAnimationFrame(draw)
}
const stir = () => { if (active()) wakeHighlight() }
document.addEventListener('focusin', stir)
document.addEventListener('scroll', stir, { capture: true, passive: true })
window.addEventListener('resize', stir)

let bumps = 0
/** How often the ring has run into the end of something: gamepad.ts tells a step from a bump by it */
export const bumpCount = () => bumps

/** Nothing further that way: the ring leans and springs back, so a press is never just ignored */
export function bump (dir: 'up' | 'down' | 'left' | 'right') {
  const by = 9
  bumps++
  nudge = { x: dir === 'left' ? -by : dir === 'right' ? by : 0, y: dir === 'up' ? -by : dir === 'down' ? by : 0 }
  stir()
}

/** A press: the ring closes in on the control for a moment */
export function pressed () {
  dip = 5
  stir()
}

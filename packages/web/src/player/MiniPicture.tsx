// The small player of the TV layout: a picture in the corner that carries on while you look around.
// (With a mouse it is a bar with buttons along the bottom: MiniControls.tsx.)
//
// Nothing on it can be highlighted, so it is never in the way of getting about. One button of the
// controller is its own (⧉, View): press for full screen, hold to close. ("Now playing" in the side
// menu goes to its page, and is the way to it from the guide, where View means "now".) If it would
// cover what is highlighted it moves to the other end of the edge it sits on, and stays there until
// it is in the way again. (In the guide it would rather be at the top.)

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { player } from './controller'
import { Icon } from '../ui/Icon'

interface Area { left: number, top: number, right: number, bottom: number }
const touches = (a: Area, b: Area, room: number) =>
  a.left < b.right + room && a.right > b.left - room && a.top < b.bottom + room && a.bottom > b.top - room

/** What it has to keep clear of: the highlight, and the on-screen keyboard */
function inTheWay (): Area[] {
  const ring = document.querySelector('.nav-ring.on')
  const keys = document.querySelector('.osk-panel')
  if (keys) return [keys.getBoundingClientRect()]
  // (behind a dialog or a panel it is dimmed and nobody is looking at it: let it be)
  if (!ring || document.querySelector('[data-nav-scope]')) return []
  return [ring.getBoundingClientRect()]
}

/** Moves the player's frame up or down the right-hand edge, out of the way */
function useStepAside (inside: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const frame = inside.current?.closest<HTMLElement>('.player-frame')
    if (!frame) return
    const look = () => {
      const areas = inTheWay()
      if (!areas.length) return
      // Where it is at either end, whatever it is doing now (it may be on its way)
      const { offsetLeft: left, offsetTop: low, offsetWidth: width, offsetHeight: height } = frame
      const at = (top: number): Area => ({ left, top, right: left + width, bottom: top + height })
      const covers = (spot: Area) => areas.some((area) => touches(spot, area, 6))
      const up = frame.classList.contains('up')
      const [here, there] = up ? [at(TOP), at(low)] : [at(low), at(TOP)]
      // In the guide its place is at the top: there is room beside what the programme is about
      const rather = !up && !!document.querySelector('.live-view')
      if ((covers(here) || rather) && !covers(there)) frame.classList.toggle('up', !up)
    }
    // The highlight glides and lists slide under it: a look now and then sees all of that. Only for a moment
    // after something was pressed, scrolled or changed, though: measuring the page eight times a second for as
    // long as a film plays was work a console's processor had better uses for.
    let until = performance.now() + AWAKE
    const wake = () => { until = performance.now() + AWAKE }
    const timer = setInterval(() => { if (performance.now() < until) look() }, 120)
    const heard = ['keydown', 'focusin', 'pointerdown', 'wheel', 'resize'] as const
    for (const e of heard) window.addEventListener(e, wake, { capture: true, passive: true })
    document.addEventListener('scroll', wake, { capture: true, passive: true })
    return () => {
      clearInterval(timer)
      for (const e of heard) window.removeEventListener(e, wake, { capture: true })
      document.removeEventListener('scroll', wake, { capture: true })
      frame.classList.remove('up')
    }
  }, [inside])
}
/** After something happened it looks for this long (ms): a glide or a slide is over well before */
const AWAKE = 1500
/** How far from the top it sits there (the same number is in the styles, under .player-frame.mini.up) */
const TOP = 16
/** The words on it are for when it has just appeared or changed; then it is only the picture */
const WORDS_FOR = 5000

export function MiniPicture ({ title, sub, error, loading, paused, children }: {
  title: string
  sub: string
  error: boolean
  loading: boolean
  paused: boolean
  /** The line that shows how far along it is */
  children: ReactNode
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useStepAside(ref)
  const [fresh, setFresh] = useState(true)
  useEffect(() => {
    setFresh(true)
    const t = setTimeout(() => setFresh(false), WORDS_FOR)
    return () => clearTimeout(t)
  }, [title, sub])
  return (
    <>
      {/* (for a mouse, when the TV layout is set to stay on) */}
      <button
        ref={ref}
        className="mp-open"
        tabIndex={-1}
        onClick={() => player.setMode('full')}
        aria-label={`${title}. Full screen`}
      />
      <div className={'mp-words' + (fresh || error || paused ? ' on' : '')}>
        <b>{title}</b>
        {sub && <span className={error ? 'err' : undefined}>{sub}</span>}
      </div>
      {loading && !error && <span className="mp-mark"><span className="spinner" /></span>}
      {paused && !error && <span className="mp-mark"><Icon name="pause" size={30} /></span>}
      {children}
    </>
  )
}

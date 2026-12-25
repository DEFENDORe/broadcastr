// Player frame + controls. The app has ONE <video> element (owned by the controller);
// whichever frame is mounted adopts it, so moving between docked / full / mini never
// interrupts playback.
//
// The controls lay themselves out from the size of the player itself (CSS container queries),
// not the window: a small docked player hides secondary buttons and moves them into the
// settings panel, so nothing is ever cut off.

import { usePhoneSideways } from '../ui/PhoneOrientation'
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { player } from './controller'
import { isTv, usePlayer, playerStore } from './state'
import { SleepNote } from './SleepNote'
import { StepNote } from './StepNote'
import { isIos } from './engines'
import { SkipButton } from './SkipButton'
import { skipNow, skipStore } from './skips'
import { useCouch } from '../input/couch'
import { useMirrored } from '../app/togetherStore'
import { keysMode } from '../input/mode'
import { Icon } from '../ui/Icon'
import { useStore } from '../lib/store'
import { parking, placeVideo } from './place'
import { pipStore, usePip, wirePip, PipCard } from './pip'
import { fillStore, setFill, isPhone, spread } from './fill'
import { Osd } from './Osd'
import { toggleFull } from './fullscreen'
import { Controls, type Variant, type Panel } from './Controls'
import { MiniControls } from './MiniControls'
import { ChannelsPanel } from './ChannelsPanel'
import { TypedNumber, forgetTyped, goToTyped, isTyping } from './Typed'
import { ZapCard } from './ZapCard'
import { StatsColumn, StatsSheet, usePlayingGame } from './StatsPanel'
import { AboutColumn, AboutSheet, usePlayingAbout } from './AboutPanel'
import { isSide, type Side, type SideKeys } from './SidePanel'
import { Subtitles } from './Subtitles'

let wasPlaying = false

/**
 * The controls go this long after the last touch; a little longer with the highlight on one, to choose in peace
 * (ms)
 */
const HIDE_AFTER = 3000
const HIDE_ON_CONTROL = 5000

/** What is beside the picture stays open from the small player to full screen and back, which are a frame each */
let sideOpen: Side | null = null

export function PlayerFrame ({ variant }: { variant: Variant }) {
  const host = useRef<HTMLDivElement>(null)
  const item = usePlayer((s) => s.item)
  const status = usePlayer((s) => s.status)
  const [idle, setIdle] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(sideOpen)
  useEffect(() => { sideOpen = isSide(panel) ? panel : null }, [panel])
  // The highlight is on one of the buttons: the hints are about those then
  const [onBar, setOnBar] = useState(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pip = usePip()
  const fill = useStore(fillStore, (s) => s.fill)
  const couch = useCouch()
  const mirrored = useMirrored()
  const pinch = useRef(0)
  const pipN = useStore(pipStore, (s) => s.n)
  wirePip()
  // A phone turned sideways: this player covers the screen where it is, with the full-screen controls.
  // Only its look changes (the element and the video in it stay put), so turning back is just as clean.
  const sideways = usePhoneSideways() && !!item
  const shown: Variant = sideways ? 'full' : variant

  // iPhone Safari can keep drawing the player at its old size after the phone turns: the box has
  // changed but the picture in it doesn't follow until something lays it out again. The controls
  // used to do that by accident (they were redrawn twice a second), which hid how often the first
  // nudges came too early: the turn can take a second to settle. So the nudge now follows what
  // actually happens. Whenever the phone turns, or the window or the player's own box changes
  // size, the picture and the box it sits in are laid out again, a few times as the turn ends.
  useEffect(() => {
    // Only there: nowhere else needs it, and it is work on every resize
    if (!isIos()) return
    let timers: ReturnType<typeof setTimeout>[] = []
    const nudge = () => {
      const el = host.current
      if (!el) return
      const v = player.video
      const box = el.parentElement
      // A change too small to see (the picture one pixel narrower for two frames), taken back
      // again: taking it back is what makes the browser work the sizes out afresh
      const inside = el.contains(v)
      if (inside) v.style.width = Math.max(1, v.getBoundingClientRect().width - 1) + 'px'
      if (box) box.style.minHeight = '1px'
      let back = false
      const undo = () => {
        if (back) return
        back = true
        if (inside) v.style.width = ''
        if (box) box.style.minHeight = ''
      }
      // After two frames have been drawn with the change; or shortly anyway, when the browser is
      // not drawing frames just now (the page in the background, the phone saving power)
      requestAnimationFrame(() => requestAnimationFrame(undo))
      setTimeout(undo, 250)
    }
    const soon = () => {
      timers.forEach(clearTimeout)
      timers = [60, 450, 1200].map((ms) => setTimeout(nudge, ms))
    }
    soon()
    window.addEventListener('orientationchange', soon)
    window.addEventListener('resize', soon)
    screen.orientation?.addEventListener?.('change', soon)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon)
    if (host.current) watch?.observe(host.current)
    return () => {
      timers.forEach(clearTimeout)
      window.removeEventListener('orientationchange', soon)
      window.removeEventListener('resize', soon)
      screen.orientation?.removeEventListener?.('change', soon)
      watch?.disconnect()
    }
  }, [sideways, variant])

  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const v = player.video
    if (pip) return // stays parked while it's in the floating window
    const resume = wasPlaying || (!v.paused && !v.ended)
    wasPlaying = false
    placeVideo(el, v)
    // Browsers pause a <video> that leaves the page even briefly; carry on if it was playing
    if (resume && v.paused && playerStore.get().item) v.play().catch(() => undefined)
    return () => {
      // Park the video (still in the document) until the next frame adopts it
      if (el.contains(v)) { wasPlaying = !v.paused && !v.ended; placeVideo(parking(), v) }
    }
  }, [variant, pip, pipN])

  // The keyboard or a controller is on one of the controls, not on the picture
  const onControl = () => {
    const a = document.activeElement
    return keysMode() && !!a && a !== host.current && !!host.current?.contains(a)
  }
  const poke = useCallback(() => {
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setIdle(true), onControl() ? HIDE_ON_CONTROL : HIDE_AFTER)
  }, [])
  useEffect(() => { poke(); return () => clearTimeout(idleTimer.current) }, [poke])
  // The game's numbers go when the game does; another channel with a game on has its own
  // (what TMDB knows of what plays is the same kind of thing: it stays for the next episode or programme, and
  // while that is being found out)
  const game = usePlayingGame()
  const about = usePlayingAbout()
  const statsKeys = useRef<SideKeys>(null)
  const side = panel === 'stats' ? !!game : panel === 'about' ? !!about : false
  const split = side && shown === 'full'
  useEffect(() => { setPanel((p) => isSide(p) ? p : null) }, [item])
  // (on a TV the small player's page is the guide, which they would cover)
  const gone = panel === 'stats' ? !game : panel === 'about' ? about === null : false
  const over = isSide(panel) && (gone || shown === 'mini' || (shown === 'dock' && couch))
  useEffect(() => { if (over) setPanel(null) }, [over])
  // (the TV layout: the picture has the arrows, which are for the numbers beside it)
  useEffect(() => { if (split && couch) host.current?.focus({ preventScroll: true }) }, [split, couch])
  const closeStats = useCallback(() => setPanel(null), [])
  // Full screen only: the list of channels, and a number being typed
  useEffect(() => {
    if (shown === 'full') return
    setPanel((p) => p === 'channels' ? null : p)
    forgetTyped()
  }, [shown])
  const closeChannels = () => { setPanel(null); host.current?.focus({ preventScroll: true }) }

  // Full screen takes the focus, so the keyboard or controller drives the player, and hands it back
  // to whatever had it (the guide, a poster) when it closes
  useEffect(() => {
    if (variant !== 'full') return
    const before = document.activeElement as HTMLElement | null
    host.current?.focus({ preventScroll: true })
    return () => {
      if (before?.isConnected && before !== document.body && keysMode()) before.focus({ preventScroll: true })
    }
  }, [variant])

  // Controls stay up while paused, loading, showing an error or with a panel over the picture. Otherwise they go
  // when nothing has been touched for a while, whatever the highlight is on: it goes back to the
  // picture with them, as it must never be on something invisible. (Pausing and playing again leaves
  // it on the play button.) A hiccup in the stream brings back only the spinner.
  const buffering = status === 'buffering'
  const keepUp = (status !== 'playing' && !buffering) || (panel !== null && !isSide(panel))
  const hidden = idle && !keepUp && shown !== 'mini'
  useEffect(() => { if (hidden && onControl()) host.current?.focus({ preventScroll: true }) }, [hidden])
  // (the highlight going back to the picture is not somebody touching something)
  const onFocusMoved = (to: EventTarget | null) => {
    setOnBar(to instanceof Element && !!to.closest('.pc-bar, .pc-top'))
    if (to !== host.current || shown !== 'full') poke()
  }
  // A browser also says the pointer moved when the page changed under it
  const pointer = useRef({ x: -1, y: -1 })
  const onPointerMove = (e: React.PointerEvent) => {
    const was = pointer.current
    if (was.x === e.screenX && was.y === e.screenY) return
    pointer.current = { x: e.screenX, y: e.screenY }
    poke()
  }

  // Keys on the player itself (the frame has the focus, not one of its buttons):
  //   small player   Enter opens it full screen; the arrows move on to what's around it
  //   full screen    left / right skip, up / down change channel (live) or volume (a movie),
  //                  Enter brings up the controls with the focus on play / pause.
  //                  On a control: arrows move between controls, Escape goes back to the picture.
  const onKey = (e: React.KeyboardEvent) => {
    const self = e.target === e.currentTarget
    // (reading the numbers beside the picture doesn't bring the controls up over it)
    if (split && couch && self && !isTyping() && statsKeys.current?.(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    poke()
    if (shown === 'dock') {
      if (self && e.key === 'Enter' && item) { player.setMode('full'); e.preventDefault() }
      return
    }
    if (shown !== 'full') return
    const took = () => { e.preventDefault(); e.stopPropagation() }
    // A channel's number is being typed: OK goes there now, Back forgets it
    if (isTyping() && (e.key === 'Enter' || e.key === 'Escape')) {
      if (e.key === 'Enter') void goToTyped(); else forgetTyped()
      took()
      return
    }
    // A panel is open: Back closes that, not the player behind it
    const channelsKey = e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey
    if (panel === 'channels' && (e.key === 'Escape' || (channelsKey && !(e.target instanceof HTMLSelectElement)))) {
      closeChannels()
      took()
      return
    }
    if (panel && e.key === 'Escape') {
      setPanel(null)
      took()
      return
    }
    // The channels: on a TV also below the buttons, where there is nothing else
    const belowBar = couch && e.key === 'ArrowDown' && !e.repeat && !!(e.target as HTMLElement).closest('.pc-bar')
    if (!panel && isTv(item) && (belowBar || channelsKey)) {
      setPanel('channels')
      took()
      return
    }
    if ((e.key === 'o' || e.key === 'O') && !panel) {
      setPanel('settings')
      took()
      return
    }
    if ((e.key === 'i' || e.key === 'I' || e.key === 'ContextMenu') && !panel) {
      setPanel('info')
      took()
      return
    }
    const toBar = () => {
      const first = host.current?.querySelector<HTMLElement>('.pc-error-card button, .pc-bar .pbtn')
      if (first) { first.focus({ preventScroll: true }); took() }
    }
    // (the button that is there by itself says it is A)
    if (self && e.key === 'Enter' && skipStore.get().fresh && skipNow()) took()
    else if (self && e.key === 'Enter') toBar()
    // A movie on a TV: up and down bring up the controls too (the volume is the TV's own business)
    else if (self && couch && !e.repeat && !playerStore.get().live && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      toBar()
    } else if (!self && e.key === 'Escape' && !panel) {
      host.current?.focus({ preventScroll: true })
      // The controls go at once: Back means "put that away", not "in three seconds"
      if (couch) { clearTimeout(idleTimer.current); setIdle(true) }
      took()
    }
  }

  return (
    <div
      ref={host}
      className={`player-frame ${shown}${sideways ? ' sideways' : ''}${hidden ? buffering ? ' idle waiting' : ' idle' : ''}${panel === 'channels' ? ' picking' : ''}${pip && item ? ' pip' : ''}${split ? ' split' : ''}${shown === 'mini' && mirrored && !couch ? ' mirrors' : ''}${(sideways || shown === 'full') && isPhone() ? (fill ? ' zoom' : ' fit') : ''}`}
      tabIndex={item && shown !== 'mini' ? 0 : -1}
      aria-label={!item ? undefined
        : shown === 'dock' ? 'Player. Enter for full screen'
        : shown === 'full' ? 'Player'
        : undefined}
      {...(item && shown === 'dock' ? { 'data-nav-atomic': '' }
        : item && shown === 'full' ? { 'data-nav-scope': '' }
        : {})}
      onPointerMove={onPointerMove}
      onPointerDown={poke}
      onKeyDown={onKey}
      onFocus={(e) => onFocusMoved(e.target)}
      onBlur={(e) => onFocusMoved(e.relatedTarget)}
      onTouchStart={(e) => {
        if (e.touches.length === 2 && (sideways || shown === 'full') && isPhone()) pinch.current = spread(e.touches)
      }}
      onTouchMove={(e) => {
        if (pinch.current && e.touches.length === 2) {
          const d = spread(e.touches) / pinch.current
          if (d > 1.15) { setFill(true); pinch.current = 0 } else if (d < 0.87) { setFill(false); pinch.current = 0 }
        }
      }}
      onTouchEnd={() => { pinch.current = 0 }}
      onDoubleClick={(e) => {
        if (
          !sideways
          && ((e.target as HTMLElement).classList.contains('player-video')
            || (e.target as HTMLElement).classList.contains('player-click'))
        ) {
          toggleFull(variant)
        }
      }}
    >
      {item
        ? shown === 'mini'
          ? <MiniControls />
          : (
            <>
              {pip ? <PipCard /> : <ZapCard />}
              <Subtitles />
              <Controls variant={shown} sideways={sideways} panel={panel} setPanel={setPanel} onBar={onBar} />
              {split && panel === 'stats' && game && (
                <StatsColumn game={game} close={closeStats} keys={statsKeys} couch={couch} />
              )}
              {split && panel === 'about' && about && (
                <AboutColumn about={about} close={closeStats} keys={statsKeys} couch={couch} />
              )}
              {panel === 'stats' && game && shown === 'dock' && (
                <StatsSheet game={game} close={closeStats} host={host} />
              )}
              {panel === 'about' && about && shown === 'dock' && (
                <AboutSheet about={about} close={closeStats} host={host} />
              )}
              {panel === 'channels' && <ChannelsPanel close={closeChannels} />}
              <SkipButton />
              <Osd />
              {shown === 'full' && <TypedNumber />}
              <SleepNote />
              <StepNote />
            </>
          )
        : <div className="player-empty"><Icon name="tv" size={44} /><span>Pick something to watch</span></div>}
    </div>
  )
}

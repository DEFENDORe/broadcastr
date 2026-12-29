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
import { isTv, usePlayer, playerStore, type PlayItem } from './state'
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
import { wireAirplay } from './airplay'
import { pipStore, usePip, wirePip, PipCard } from './pip'
import { useShape } from './shape'
import { fillStore, setFill, isPhone, spread } from './fill'
import { Osd } from './Osd'
import { fullPlayerOnTop, toggleFull } from './fullscreen'
import { Controls, type Variant, type Panel } from './Controls'
import { MiniControls } from './MiniControls'
import { ChannelsPanel } from './ChannelsPanel'
import { TypedNumber, forgetTyped, goToTyped, isTyping } from './Typed'
import { ZapCard } from './ZapCard'
import { StatsColumn, StatsOver, usePlayingGame } from './StatsPanel'
import { AboutColumn, AboutOver, usePlayingAbout } from './AboutPanel'
import { isSide, type Side, type SideKeys } from './SidePanel'
import { onScreen } from './onScreen'
import { openProgramme } from '../views/programme/store'
import { Subtitles } from './Subtitles'

let wasPlaying = false

/**
 * The controls go this long after the last touch; a little longer with the highlight on one, to choose in peace
 * (ms)
 */
const HIDE_AFTER = 3000
const HIDE_ON_CONTROL = 5000

/** After a skip, right is another one for this long (ms), also once the picture is live again */
const SKIPPING = 1500

/**
 * What can be done with the channel that plays and what is on it, as in the guide: record, favourite, lock. The
 * stream's own details are one step further. False: it isn't a channel.
 */
function channelOptions (item: PlayItem | null, details: () => void): boolean {
  const at = onScreen(item)
  if (!at) return false
  openProgramme(at.ch, at.block, playerStore.get().lineup, null, undefined, details)
  return true
}

/** What is beside the picture stays open from the small player to full screen and back, which are a frame each */
let sideOpen: Side | null = null

export function PlayerFrame ({ variant }: { variant: Variant }) {
  const host = useRef<HTMLDivElement>(null)
  const item = usePlayer((s) => s.item)
  const status = usePlayer((s) => s.status)
  const failed = usePlayer((s) => !!s.error)
  const [idle, setIdle] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(sideOpen)
  useEffect(() => { sideOpen = isSide(panel) ? panel : null }, [panel])
  /** The panels that led to the one that is open, itself last: options → subtitles → their timing */
  const panelWay = useRef<Panel[]>([])
  useEffect(() => {
    const way = panelWay.current
    const at = panel ? way.indexOf(panel) : -1
    const top = way[way.length - 1]
    panelWay.current = !panel ? [] : at >= 0 ? way.slice(0, at + 1)
      : top === 'settings' || top === 'subs' ? [...way, panel] : [panel]
  }, [panel])
  // The highlight is on one of the buttons: the hints are about those then
  const [onBar, setOnBar] = useState<'buttons' | 'seek' | null>(null)
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pip = usePip()
  const fill = useStore(fillStore, (s) => s.fill)
  const shape = useShape(item)
  const couch = useCouch()
  const mirrored = useMirrored()
  const pinch = useRef(0)
  const pipN = useStore(pipStore, (s) => s.n)
  wirePip()
  wireAirplay()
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
  // (the TV layout's player beside the guide is a picture: its buttons are out of a remote's reach, and showed for
  // three seconds after every Back)
  const hidden = (idle || (couch && shown === 'dock')) && !keepUp && shown !== 'mini'
  useEffect(() => { if (hidden && onControl()) host.current?.focus({ preventScroll: true }) }, [hidden])
  // (the highlight going back to the picture is not somebody touching something)
  const onFocusMoved = (to: EventTarget | null) => {
    setOnBar(!(to instanceof Element) ? null : to.closest('.pc-bar, .pc-top') ? 'buttons'
      : to.closest('.ptl') ? 'seek' : null)
    if (to !== host.current || shown !== 'full') poke()
  }
  // A browser also says the pointer moved when the page changed under it
  const pointer = useRef({ x: -1, y: -1 })
  /** When somebody last skipped with the arrows */
  const skipped = useRef(-Infinity)
  const onPointerMove = (e: React.PointerEvent) => {
    const was = pointer.current
    if (was.x === e.screenX && was.y === e.screenY) return
    pointer.current = { x: e.screenX, y: e.screenY }
    poke()
  }

  // A finger on the full-screen picture while the controls are hidden only brings them. By the time it is a click they
  // are there, with a button under the finger that nobody saw: the big one in the middle paused the picture. (The
  // press before the click counts too: it is what the seek bar goes by.)
  const unseen = useRef<string | null>(null)
  const onPointerDownCapture = (e: React.PointerEvent) => {
    unseen.current = !hidden || shown !== 'full' || e.pointerType !== 'touch' ? null
      // (the skip button may be there by itself)
      : '.pc-top, .pc-center, .pc-bottom' + (skipStore.get().fresh ? '' : ', .skip-part')
  }
  const notSeen = (e: React.MouseEvent) => {
    if (!unseen.current || !(e.target as Element).closest(unseen.current)) return
    e.preventDefault()
    e.stopPropagation()
  }
  const onClickCapture = (e: React.MouseEvent) => { notSeen(e); unseen.current = null }

  // Keys on the player itself (the frame has the focus, not one of its buttons):
  //   small player   Enter opens it full screen; the arrows move on to what's around it
  //   full screen    left / right skip, up / down change channel (live) or volume (a movie),
  //                  Enter brings up the controls with the focus on play / pause.
  //                  On a control: arrows move between controls, Escape goes back to the picture.
  const onKey = (e: React.KeyboardEvent) => {
    unseen.current = null
    // (a dialog over the picture has the keys, also when the button that opened it still has the focus)
    if (shown === 'full' && !fullPlayerOnTop()) return
    const self = e.target === e.currentTarget
    // (reading the numbers beside the picture doesn't bring the controls up over it)
    if (split && couch && self && !isTyping() && statsKeys.current?.(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    poke()
    if (shown === 'dock') {
      if (panel && !isSide(panel) && e.key === 'Escape') {
        setPanel(null)
        e.preventDefault()
        e.stopPropagation()
        return
      }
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
      // (one of the options goes back to the list it was picked from)
      const way = panelWay.current
      setPanel(way.length > 1 ? way[way.length - 2] : null)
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
      if (!failed && couch && channelOptions(item, () => setPanel('info'))) { took(); return }
      setPanel('info')
      took()
      return
    }
    // It doesn't play: what can be done about it has the highlight and keeps the arrows (it is a scope of its own),
    // but up and down still go on to another channel, and Back leaves at once
    if (failed && (couch || e.key === 'Escape')) {
      const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (couch && by && item?.kind === 'live' && !host.current?.querySelector('.pc-busy-row')) {
        player.channelStep(by, e.repeat)
        took()
      }
      return
    }
    // At live there is nothing further on: right brings the channels there. (Not in the middle of skipping on.)
    if (self && couch && !panel && e.key === 'ArrowRight' && item?.kind === 'live' && !e.repeat) {
      const now = performance.now()
      const skipping = now - skipped.current < SKIPPING
      if (playerStore.get().atLive && !skipping) { setPanel('channels'); took(); return }
    }
    if (self && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) skipped.current = performance.now()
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
      className={`player-frame ${shown}${sideways ? ' sideways' : ''}${hidden ? buffering ? ' idle waiting' : ' idle' : ''}${panel === 'channels' ? ' picking' : ''}${pip && item ? ' pip' : ''}${split ? ' split' : ''}${shown === 'mini' && mirrored && !couch ? ' mirrors' : ''}${(sideways || shown === 'full') && isPhone() ? (fill ? ' zoom' : ' fit') : ''}${shape && !isPhone() ? ' shape-' + shape : ''}`}
      tabIndex={item && shown !== 'mini' ? 0 : -1}
      aria-label={!item ? undefined
        : shown === 'dock' ? 'Player. Enter for full screen'
        : shown === 'full' ? 'Player'
        : undefined}
      {...(item && shown === 'dock' ? { 'data-nav-atomic': '' }
        : item && shown === 'full' ? { 'data-nav-scope': '' }
        : {})}
      onPointerMove={onPointerMove}
      onPointerDownCapture={onPointerDownCapture}
      onPointerCancel={() => { unseen.current = null }}
      onMouseDownCapture={notSeen}
      onClickCapture={onClickCapture}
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
                <StatsOver game={game} close={closeStats} />
              )}
              {panel === 'about' && about && shown === 'dock' && (
                <AboutOver about={about} close={closeStats} />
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

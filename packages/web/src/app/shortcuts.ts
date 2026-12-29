// The keyboard's shortcuts, and a controller's button for the video.

import { isTv, playerStore } from '../player/state'
import { speedStep } from '../player/speed'
import { closeVideo, leaveFull, player } from '../player/controller'
import { feedback } from '../input/feedback'
import { isCouch, toggleCouch } from '../input/couch'
import { usingKeyboard } from '../input/mode'
import { enterPage } from '../input/spatial'
import { dialogOnTop, fullPlayerOnTop, toggleBrowserFullscreen } from '../player/fullscreen'
import { firstPress } from '../player/mediaKeys'
import { pipSupported, togglePip } from '../player/pip'
import { toLastChannel } from '../player/lastChannel'
import { typeDigit } from '../player/Typed'
import { onShellMessage, screenDoc } from '../shell/shell'
import { navStore, navigate } from './nav'

/** The app's window over the whole screen, or back (the player has its own button for that) */
function wholeScreen () {
  if (screenDoc.fullscreenElement) screenDoc.exitFullscreen().catch(() => undefined)
  else screenDoc.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined)
}

/** Held this long (ms), the video's button closes it */
const HOLD_TO_CLOSE = 550

/**
 * The TV layout's button for the video (a controller's View), while something plays. Press: full
 * screen, or from there back to the small player. Hold, anywhere: close it. In the guide a press is
 * "now", as it is with nothing playing. True when the press was for it.
 */
function videoButton (): (down: boolean) => boolean {
  let holding: ReturnType<typeof setTimeout> | undefined
  let tap: (() => void) | null = null
  return (down) => {
    if (!down) {
      const pressed = !!holding
      clearTimeout(holding)
      holding = undefined
      if (pressed) tap?.()
      return pressed
    }
    const p = playerStore.get()
    const full = p.mode === 'full'
    // (not from behind a dialog: what is in front comes first)
    if (!p.item || (!full && document.querySelector('[data-nav-scope]'))) return false
    tap = full ? leaveFull : () => player.setMode('full')
    if (!full && navStore.get().view === 'live') {
      // Straight away, not when it is let go: going to now does no harm if it turns out to be a hold
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Home',
        bubbles: true,
        cancelable: true,
      }))
      tap = null
    }
    clearTimeout(holding)
    holding = setTimeout(() => {
      holding = undefined
      closeVideo()
      feedback('back')
    }, HOLD_TO_CLOSE)
    return true
  }
}

/** Keys that turn something on or off, or do a thing once: a held one says so over and over */
const ONCE = new Set([
  'k', 'f', 'p', 'm', 'r', 'LastChannel', 'Backspace', 'MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop',
])

/** Player shortcuts that work anywhere (when not typing). */
export function installShortcuts () {
  const video = videoButton()
  const onKeyUp = (e: KeyboardEvent) => { if (e.key === 'VideoButton') video(false) }
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
    // A controller's Y and Menu while browsing the TV layout (they arrive as these two keys)
    const inFull = !!playerStore.get().item && playerStore.get().mode === 'full'
    if (isCouch() && !inFull && e.key === 'BrowserSearch') {
      navigate('search')
      enterPage()
      e.preventDefault()
      return
    }
    if (e.key === 'VideoButton') { if (!e.repeat && video(true)) e.preventDefault(); return }
    if (e.key === 'ZoomToggle') {
      wholeScreen()
      e.preventDefault()
      return
    }
    const t = e.target as HTMLElement
    // Typing is typing, and a list of choices has its own keys. A slider or a switch only has the keys that move
    // or flip it: everything else is the player's as anywhere, or K, F and M were dead after a click on the seek
    // bar. A remote's own buttons for the video (play, rewind, channel up) mean the video wherever the highlight is.
    const box = t instanceof HTMLInputElement ? t.type : ''
    const its = box === 'range' ? /^(Arrow|Page|Home$|End$)/.test(e.key)
      : box === 'checkbox' || box === 'radio' ? /^(Arrow| $|Enter$)/.test(e.key)
      : !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    if (its && !/^(Media|Channel)/.test(e.key)) return
    // (with a dialog open and nothing in it in hand, M muted what played behind it and R began a recording)
    if (!/^(Media|Channel)/.test(e.key) && dialogOnTop()) return
    // The TV layout, and back (not while a film fills the screen: there the layout makes no difference)
    if ((e.key === 't' || e.key === 'T') && !e.repeat && !inFull && toggleCouch()) {
      if (isCouch()) { usingKeyboard(); enterPage() }
      e.preventDefault()
      return
    }
    const p = playerStore.get()
    const still = p.status === 'paused' || p.status === 'error'
    if (!p.item) return
    const full = p.mode === 'full'
    // (a dialog over the full-screen picture has the keys: only a remote's own buttons for the video go past it)
    if (full && !fullPlayerOnTop() && !/^(Media|Channel)/.test(e.key)) return
    const inPlayer = full || !!t.closest?.('.player-frame')
    const onPicture = t.tagName !== 'BUTTON' && !(t instanceof HTMLInputElement) && !t.closest?.('.sp')
    // The list of channels over the picture has pages of its own
    const inList = !!t.closest?.('.chp')
    // (once is once: held a little long, K paused and played by turns, and R began recording after recording. A
    // held space or Enter on a button is the button's own business.)
    if (e.repeat && (ONCE.has(e.key) || (e.key === ' ' && inPlayer && t.tagName !== 'BUTTON'))) {
      e.preventDefault()
      return
    }
    let handled = true
    switch (e.key) {
      case 'k': player.togglePlay(); break
      case 'MediaPlayPause': if (firstPress()) player.togglePlay(); break
      // (a remote with play and pause as buttons of their own)
      case 'MediaPlay': if (firstPress() && still) player.togglePlay(); break
      case 'MediaPause': if (firstPress() && !still) player.togglePlay(); break
      case 'MediaStop': closeVideo(); break
      case ' ': if (inPlayer && t.tagName !== 'BUTTON') player.togglePlay(); else handled = false; break
      case 'f': toggleBrowserFullscreen(); break
      case 'p': if (pipSupported()) togglePip(); else handled = false; break
      case 'm': player.setMuted(!p.muted); break
      // (a controller's right stick pressed in, a remote's own button for it)
      case 'LastChannel': case 'Backspace': if (full && isTv(p.item)) void toLastChannel(); else handled = false; break
      case 'MediaRewind': case 'j': player.skip(-30); break
      case 'MediaFastForward': case 'l': player.skip(30); break
      case 'ChannelUp': player.channelStep(-1, e.repeat); break
      case 'ChannelDown': player.channelStep(1, e.repeat); break
      // Full screen with the picture (not a control) in focus: left / right skip; up / down change
      // channel on live TV and the volume on anything else
      case 'ArrowLeft': if (full && onPicture) player.skip(-10); else handled = false; break
      case 'ArrowRight': if (full && onPicture) player.skip(10); else handled = false; break
      case 'ArrowUp':
        if (full && onPicture) {
          if (p.live) player.channelStep(-1, e.repeat); else player.volumeStep(1)
        } else {
          handled = false
        }
        break
      case 'ArrowDown':
        if (full && onPicture) {
          if (p.live) player.channelStep(1, e.repeat); else player.volumeStep(-1)
        } else {
          handled = false
        }
        break
      case '>': speedStep(1); break
      case '<': speedStep(-1); break
      case '+': case '=': player.volumeStep(1); break
      case '-': case '_': player.volumeStep(-1); break
      case 'PageUp': if (full && !inList) player.channelStep(-1, e.repeat); else handled = false; break
      case 'PageDown': if (full && !inList) player.channelStep(1, e.repeat); else handled = false; break
      case 'r':
        if (p.live) { if (p.recording) player.recorder.stop(); else player.recorder.start({}) } else handled = false
        break
      default:
        if (/^\d$/.test(e.key) && full && isTv(p.item)) typeDigit(e.key); else handled = false
    }
    if (handled) e.preventDefault()
  }
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', onKeyUp)
  // A TV app that has gone out of sight (Android's Home button): nobody is watching, and the
  // provider's stream may be wanted elsewhere. (Where a film had got to is kept, as it always is.)
  const quiet = onShellMessage((message) => { if (message === 'gone' && playerStore.get().item) player.stop() })
  return () => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKeyUp)
    quiet()
  }
}

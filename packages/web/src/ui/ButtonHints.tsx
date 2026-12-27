// TV layout: the line along the bottom that says what the controller's buttons do right now. It
// follows where you are (the side menu, the groups, the page), so nothing has to be remembered.
// With a TV's remote it names the remote's buttons, and leaves out what a remote hasn't got. With a
// keyboard it names its keys, likewise.

import { useEffect, useState } from 'react'
import { useNav } from '../app/nav'
import { useStore } from '../lib/store'
import { litStore } from '../views/programme/store'
import { isTv, usePlayer } from '../player/state'
import { shell } from '../shell/shell'
import { useKeyboard, useRemote } from '../input/mode'
import { useSteps } from '../input/gamepad'

type Hint = [button: string, does: string]

/** A controller's button as a remote calls it (input/remoteKeys.ts); a remote has none of the others */
const ON_A_REMOTE: Record<string, string> = { A: 'OK', B: 'Back', X: 'Hold OK' }

/**
 * …and the key a keyboard has for it. Anything else is taken for the name of a key: where one does on a
 * keyboard what a button does on a controller differs from page to page, so whoever lists the hints says which.
 */
const ON_A_KEYBOARD: Record<string, string> = { A: 'Enter', B: 'Esc', X: 'I', LT: 'PgUp', RT: 'PgDn' }
/** What a keyboard has no key for: the groups are to the left, search and the rest are in the side menu */
const NOT_ON_A_KEYBOARD = new Set(['LB', 'RB', 'Y', 'Menu', 'View'])

/**
 * One of the controller's buttons, drawn as it looks: as the remote's button when a remote is in hand, as the
 * keyboard's key when that is
 */
export function PadKey ({ button }: { button: string }) {
  const remote = useRemote()
  const keyboard = useKeyboard()
  if (keyboard) {
    // (the two that page up and down stand together, as the triggers do)
    return <kbd className={'pad-btn key' + (button === 'LT' ? ' b-lt' : '')}>{ON_A_KEYBOARD[button] ?? button}</kbd>
  }
  const label = remote ? ON_A_REMOTE[button] ?? button : button === 'View' ? '⧉' : button === 'Menu' ? '☰' : button
  return <kbd className={'pad-btn b-' + button.toLowerCase()}>{label}</kbd>
}

/** The pane the focus is in (spatial.ts keeps it on the page's root element) */
function usePane () {
  const read = () => document.documentElement.dataset.pane ?? ''
  const [pane, setPane] = useState(read)
  useEffect(() => {
    const watch = new MutationObserver(() => setPane(read()))
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-pane'] })
    return () => watch.disconnect()
  }, [])
  return pane
}

/**
 * Whether the highlight is on something of this class, which has buttons of its own: the side menu's Now playing
 * (app/Rail.tsx), an episode in a show's list (views/vod/SeriesDetail.tsx)
 */
function useFocusOn (cls: string) {
  const read = () => !!document.activeElement?.classList.contains(cls)
  const [on, setOn] = useState(read)
  useEffect(() => {
    // (focusEvents.ts sends focusin itself where the browser doesn't)
    const look = () => setOn(read())
    document.addEventListener('focusin', look)
    document.addEventListener('focusout', look)
    return () => { document.removeEventListener('focusin', look); document.removeEventListener('focusout', look) }
  }, [])
  return on
}

const STEPS: Partial<Record<string, string>> = {
  live: 'Groups',
  movies: 'Categories',
  series: 'Categories',
  recordings: 'Tab',
  activity: 'Tab',
  settings: 'Section',
}

export function ButtonHints ({ firstRun }: { /** The first-run guide is in place of the page */ firstRun?: boolean }) {
  const remote = useRemote()
  const keyboard = useKeyboard()
  const pane = usePane()
  const view = useNav((s) => s.view)
  const detail = useNav((s) => !!s.detail)
  const section = useNav((s) => !!s.section)
  const docked = usePlayer((s) => !!s.item && s.mode === 'dock')
  const mini = usePlayer((s) => !!s.item && s.mode === 'mini')
  const onNowPlaying = useFocusOn('rail-np') && pane === 'rail'
  const onEpisode = useFocusOn('episode')
  const tv = usePlayer((s) => isTv(s.item))
  const steps = useSteps()
  const litNow = useStore(litStore, (s) => s.now)
  const hints: Hint[] = []
  /** The video's button: a controller's View. A keyboard has a key for each thing it does, and none to hold. */
  const video = (does: string, key: string, short: string): Hint => keyboard ? [key, short] : ['View', does]
  // (in a TV app, Back in the menu closes the video: there is nothing else left for it to close)
  const backCloses = pane === 'rail' && !!shell?.tv && (docked || mini)
  if (onNowPlaying) {
    hints.push(['A', remote && !tv ? 'Full screen' : 'Go to it'])
    if (!backCloses) hints.push(['X', 'Close the video'])
  }
  else if (pane === 'rail') hints.push(['A', 'Open'])
  else if (firstRun) hints.push(['A', 'Select'])
  else if (pane === 'groups') hints.push(['A', 'Open'], ['LB', ''], ['RB', 'Next'], ['LT', ''], ['RT', 'Page up, down'])
  else {
    // (a programme that isn't on now: OK opens what can be done with it, as X does)
    if (view === 'live') hints.push(...(litNow ? [['A', 'Watch'], ['X', 'Options']] : [['A', 'Options']]) as Hint[])
    else hints.push(['A', view === 'settings' && !section ? 'Open' : 'Select'])
    if (onEpisode) hints.push(['X', 'Watched or not'])
    if (steps && STEPS[view] && !detail && (view !== 'settings' || section)) {
      hints.push(['LB', ''], ['RB', STEPS[view]!])
    }
    if (view === 'live') hints.push(video(docked || mini ? 'Now · hold to close video' : 'Now', 'Home', 'Now'))
  }
  if (mini && view !== 'live') hints.push(video('Full screen · hold to close', 'F', 'Full screen'))
  if (view !== 'search') hints.push(['Y', 'Search'])
  if (!shell?.tv) hints.push(['Menu', 'Whole screen'])
  if (pane !== 'rail') hints.push(['B', section ? 'All settings' : 'Back'])
  else if (backCloses) hints.push(['B', 'Close the video'])
  else if (remote && shell?.leave) hints.push(['B', 'Leave'])
  // A remote's few buttons. What it can't do from here is on the page or in the side menu
  // (Search, Now playing, the groups to the left)
  const shown = remote ? hints.filter(([button]) => button in ON_A_REMOTE)
    : keyboard ? hints.filter(([button]) => !NOT_ON_A_KEYBOARD.has(button)) : hints
  if (remote && (mini || docked) && view !== 'live' && pane !== 'rail') {
    shown.splice(-1, 0, ['◂', 'Now playing, in the menu'])
  }
  return (
    <div className="pad-hints" aria-hidden="true">
      {shown.map(([button, does]) => (
        <span key={button} className="pad-hint">
          {button === '◂' ? <kbd className="pad-btn">◂</kbd> : <PadKey button={button} />}
          {does}
        </span>
      ))}
    </div>
  )
}

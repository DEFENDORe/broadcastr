// AirPlay: the picture on an Apple TV, or a TV that knows AirPlay, from Safari on an iPhone, an iPad or a Mac.
//
// Safari finds the screens and does the sending. The TV then fetches the video from the server by itself, by the
// address the video has here, so that address has to be all it needs (controller.ts, `fetchable`). An iPhone always
// plays in a way that can be sent. A Mac or an iPad plays piece by piece, which can't: there the same thing is started
// again as Apple's own player takes it (engines.ts, `playAsApple`), for as long as something plays.

import { createStore, useStore } from '../lib/store'
import { toast } from '../app/state'
import { Icon } from '../ui/Icon'
import { player } from './controller'
import { canAirplay, nativeHlsOnly, playAsApple } from './engines'
import { playerStore } from './state'

type AirVideo = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void
  webkitCurrentPlaybackTargetIsWireless?: boolean
}

/** There is a screen to send to, and the picture is on one */
const airStore = createStore({ screens: false, on: false })

/** This computer by a name only it knows: a TV would look for the server in itself */
const onlyHere = () => /^(localhost|127\.|\[::1\])|\.localhost$/.test(location.hostname)

let wired = false
export function wireAirplay () {
  if (wired || !canAirplay()) return
  wired = true
  const v = player.video as AirVideo
  v.setAttribute('x-webkit-airplay', 'allow')
  v.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
    airStore.set({ screens: (e as Event & { availability?: string }).availability === 'available' })
  })
  v.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
    airStore.set({ on: !!v.webkitCurrentPlaybackTargetIsWireless })
  })
  // (closed, and not on the TV: the next thing plays here as it always did)
  playerStore.subscribe(() => { if (!playerStore.get().item && !airStore.get().on) playAsApple(false) })
}

function pick () {
  const v = player.video as AirVideo
  if (onlyHere()) {
    toast('A TV can\'t find the server by the address this page has. Open broadcastr by the address under '
      + 'Settings → Devices & apps, and use AirPlay there.', 'error')
    return
  }
  if (nativeHlsOnly()) { v.webkitShowPlaybackTargetPicker?.(); return }
  playAsApple(true)
  v.addEventListener('loadeddata', () => {
    // (Safari only opens its list for a press, and may take this one for too long ago)
    v.webkitShowPlaybackTargetPicker?.()
    toast('Ready for AirPlay. If the list of screens doesn\'t open, press the button again.')
  }, { once: true })
  player.playAnew()
}

/** Only there where Safari sees a screen to send to */
export function AirplayButton ({ className, size }: { className: string, size?: number }) {
  const { screens, on } = useStore(airStore, (s) => s)
  if (!screens && !on) return null
  const says = on ? 'On the TV with AirPlay. Pick another screen, or this device again.'
    : 'AirPlay: show the picture on an Apple TV or a TV with AirPlay'
  return (
    <button className={className + (on ? ' on' : '')} onClick={pick} aria-label="AirPlay" title={says}>
      <Icon name="airplay" size={size} />
    </button>
  )
}

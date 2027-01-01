// Where the web client starts: signs in, sets up the input, the player and the history, then draws the app.

import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { Guarded } from './app/Guarded'
import { preloadViews } from './app/lazyView'
import { appStore } from './app/state'
import { boot, updateSettings } from './app/actions'
import { installHistory, goBack } from './app/nav'
import { installSpatialNav } from './input/spatial'
import { installGamepad } from './input/gamepad'
import { installInputMode, remoteMode, usingController } from './input/mode'
import { shell } from './shell/shell'
import { followLayout } from './shell/webSize'
import * as queries from './data/queries'
import { closeVideo, player } from './player/controller'
import { playerStore } from './player/state'
import { evenSound, installEvenSound } from './player/evenSound'
import { preloadPlayers } from './player/libs'
import { installMediaKeys } from './player/mediaKeys'
import { wireGoesOn } from './player/goesOn'
import { installLastChannel } from './player/lastChannel'
import { startSports } from './sports/store'
import { followGuide } from './player/channelGuide'
import { followStreams } from './player/streams'
import { backend } from './backend'
import { get } from './backend/http'
import { installReminders } from './app/reminders'
import { startLive } from './app/startLive'
import { installTells } from './app/tells'
import { pinAsked } from './ui/PinPrompt'
import '@fontsource-variable/inter/wght.css'
import './styles.css'

// iPhone home-screen app (older iOS has no display-mode media query): size to the whole screen
if ((navigator as Navigator & { standalone?: boolean }).standalone) {
  document.documentElement.classList.add('ios-standalone')
}

// A TV app: there is no mouse, so the highlight shows from the start (not after the first press)
if (shell?.tv) {
  document.documentElement.classList.add('tv')
  document.documentElement.classList.toggle('android-tv', shell.platform === 'android')
  usingController(remoteMode())
}

installHistory()
installSpatialNav(goBack, closeVideo)
installInputMode()
installGamepad()
installReminders()
installTells(pinAsked)
installEvenSound()
installMediaKeys()
installLastChannel()
wireGoesOn()

// Handy for debugging from the browser console: broadcastr.player.play(...), broadcastr.state()
;(window as any).broadcastr = {
  player,
  evenSound,
  backend,
  state: () => playerStore.get(),
  app: () => appStore.get(),
  updateSettings,
  queries,
}

followLayout()
createRoot(document.getElementById('root')!).render(<Guarded what="app"><App /></Guarded>)

let started = false
const afterSignIn = () => {
  if (started || appStore.get().auth !== 'ok') return
  started = true
  startSports()
  followGuide()
  followStreams()
  void startLive()
  whenShown(() => { preloadViews(); preloadPlayers() })
}
appStore.subscribe(afterSignIn)

/** Once the page that is open has what it shows (6 s at most): the rest of the app is fetched after that */
function whenShown (then: () => void, looks = 24) {
  setTimeout(() => {
    if (looks && document.querySelector('.skel-box, .boot')) whenShown(then, looks - 1)
    else then()
  }, 250)
}

/** With the server out of reach, the app goes on by itself once it answers again */
async function start () {
  await boot()
  while (appStore.get().auth === 'offline') {
    await new Promise((r) => setTimeout(r, 4000))
    if (await get('/api/status').then(() => true, () => false)) await boot()
  }
}
void start()

// Installable app (PWA); the desktop app and localhost don't need the offline shell
if (
  'serviceWorker' in navigator
  && location.protocol.startsWith('http')
  && !location.hostname.match(/^(localhost|127\.0\.0\.1)$/)
  && !navigator.userAgent.includes('Electron')
) {
  navigator.serviceWorker.register('sw.js').catch(() => undefined)
}

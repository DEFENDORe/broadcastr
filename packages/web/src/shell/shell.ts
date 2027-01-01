// The app this page is running inside, if any: a TV app that shows the web
// client in a WebView (the Xbox app in clients/xbox is the first).
//
// A WebView app is a thin shell: it finds the server, shows this page, and does the few things a
// page can't. There are two: the Xbox app (clients/xbox) and the Android TV app (clients/android).
// What a shell and the page say to each other is all here, so every shell is the same to the rest
// of the web client:
//
//   - A TV app opens /tv.html, which holds this page in a frame and enlarges it to fill the
//     screen. The frame is on the same server, so what the shell gives the outer page is read
//     from there; messages are also sent and heard there (a shell only listens to the outer one).
//   - Before any script of the page runs, the shell defines
//       window.broadcastrHost = { platform, version, model, tv, memory, shows }
//     platform: 'xbox', 'windows' or 'android'; memory: the device's, in megabytes (Android, after 0.4.0);
//     shows: it has a player of its own, which shows these kinds of picture (Android, after 0.4.0)
//   - The page sends it one word at a time (window.chrome.webview.postMessage):
//       'chooseServer'   show the shell's "where is your server?" screen
//       'awake:on' / 'awake:off'   keep the screen from dimming while something plays
//       'buzz:40:50:0'   vibrate the controller being pressed: for 40 ms, the light motor at 50
//                        percent, the heavy one at 0 (a console's WebView can't reach the motors)
//       'video:{…}'      what the shell's own player is to do (Android: `OwnPlayer` below)
//       'focus'          the controller is in use but the page hasn't the system's focus: give it that
//                        (a console can start the app without; input/focusEvents.ts copes meanwhile)
//       'leave'          Back had nothing left to close: leave the app, as a TV's apps do (Android)
//   - The shell sends the page:
//       'back'           the console's or remote's Back button
//       'away' / 'here'  something of the system's own is open over the app (the Xbox guide) and has
//                        the controller, and: it is closed again. A WebView goes on reading the
//                        controller meanwhile, so the page has to know to ignore it.
//       'gone'           the app is out of sight (the Home button): stop what plays, as nobody is
//                        watching and a provider's stream is too precious to hold for nobody
//       'key:<name>:down' / 'key:<name>:up'
//                        a button of a TV's remote (Android), pressed and let go: up, down, left,
//                        right, ok, playpause, play, pause, stop, rewind, fastforward, channelup,
//                        channeldown, lastchannel, info, menu. Only the first press is sent: the page times a
//                        held button itself (input/remote.ts). Back is 'back', as above.
//       'video:{…}'      how the shell's own player is doing (Android)
//   - A WebView app shows one server and nothing else: a link to another site goes nowhere, and
//     there is no folder to save a file to or pick one from. `canOpenLinks` and `canUseFiles` say
//     so; anything that needs one of them is left off the page there.
//
// On a computer there is no shell: the server's tray icon opens the page in the computer's own browser.

import type { ClientCaps } from '@broadcastr/core/play'

/**
 * The shell's own player, which plays behind the page (src/player/ownVideo.ts). It is told, each with the number it
 * was opened by (`id`):
 *   { do: 'open', path, offset }   a stream of the server's, from this byte on: a channel (`offset` is added to the
 *                                  path) or a recording (its bytes are asked for from there)
 *   { do: 'open', film: true, path, start, sound, sounds }   a film or a programme, from this second on, with this one
 *                                  of its sound tracks, of so many (only where the shell has `films`)
 *   { do: 'seek', to, n }          in a film: to this second. What it says from then on has `sought: n`
 *   { do: 'play' | 'pause' | 'close' }, { do: 'volume' | 'rate', to }
 *   { do: 'place', box, picture, front }   where, in ten-thousandths of the page (x, y, width, height; null: nowhere):
 *                                          the picture, black round it, in front of the page or behind it
 *   { do: 'behind', colour }       what is painted behind the page
 * and says, four times a second and when something changed:
 *   { stage, time, ahead, at, w, h, shown, lost, first }   opening, buffering, ready or ended; seconds since the
 *       beginning, and in hand; the byte it has read up to; the picture's size; pictures shown and left out; whether
 *       the first is on the screen just now
 *       of a film also { sought, whole, seeks }: the last jump it made, how long it is (0: not known), and whether it
 *       can be jumped in
 *   { caption }   what its closed captions say now
 *   { error, format, status }   it has given up; `format`: on what is in it; `status`: what the server answered, if
 *       it said no
 */
export interface OwnPlayer {
  /** What channels may have: 'h264', 'hevc', 'mpeg2video' */
  shows: string[]
  /** It plays films and recordings too (Android, after 0.5.0), and what may be in them, as in `ClientCaps` */
  films?: OwnFilms
  say: (word: Record<string, unknown>) => void
  hear: (fn: (word: Record<string, any>) => void) => () => void
}

export type OwnFilms = Pick<ClientCaps, 'video' | 'audio' | 'containers' | 'tallest'>

export interface Shell {
  /** A WebView app such as the Xbox one */
  kind: 'webview'
  /** 'xbox', 'windows', 'android' */
  platform: string
  /** Watched from across the room and driven by a controller or remote: no mouse, no keyboard */
  tv: boolean
  /** Which app and device, for people: "0.1.8 on Xbox Series S" */
  about?: string
  /** "Xbox Series S" */
  model?: string
  /** The device's memory in megabytes, if the shell says */
  memory?: number
  /** It has a player of its own */
  ownPlayer?: OwnPlayer
  /** Show the shell's own "choose a server" screen */
  chooseServer: () => void
  /** Ask for the system's focus, which a browser tells the page about its own focus by */
  takeFocus?: () => void
  /** Keep the screen on (a browser manages that itself) */
  keepAwake?: (on: boolean) => void
  /** Vibrate the controller in use, where the browser itself can't. `light` and `heavy` (its two motors): 0 to 1 */
  buzz?: (ms: number, light: number, heavy: number) => void
  /** Leave the app, when Back has nothing left to close (where the system expects that: Android) */
  leave?: () => void
}

type Listener = (message: string) => void
interface WebViewBridge {
  postMessage: (message: string) => void
  addEventListener: (type: 'message', fn: (e: { data: unknown }) => void) => void
  removeEventListener?: (type: 'message', fn: (e: { data: unknown }) => void) => void
}

/** The page around this one, when that is our own tv.html (any other page can't be looked into) */
function tvPage (): Window | null {
  try {
    return window.parent !== window && window.parent.broadcastrTv ? window.parent : null
  } catch { return null }
}
const outer = tvPage()
/** tv.html, when it is showing this page */
export const tvPageAround = () => outer

/** Set when tv.html is showing this page: how large it is drawn can be changed */
export const tvScreen = outer?.broadcastrTv ?? null

/**
 * The document whose full screen is the browser's: this page's, or tv.html's around it. Asked of the page in the
 * frame, the browser would show the frame as it is, without tv.html's enlarging. (A TV app has no full screen to
 * ask for: it has the screen.)
 */
export const screenDoc: Document = outer?.document ?? document
/** Hear the browser going into full screen and out of it. tv.html outlives this page: it is told no more then. */
export function onScreenChange (fn: () => void) {
  screenDoc.addEventListener('fullscreenchange', fn)
  const stop = () => screenDoc.removeEventListener('fullscreenchange', fn)
  if (screenDoc !== document) window.addEventListener('pagehide', (e) => { if (!e.persisted) stop() })
  return stop
}

function find (): { shell: Shell | null, bridge: WebViewBridge | null } {
  const page = outer ?? window
  const host = page.broadcastrHost ?? window.broadcastrHost
  const bridge = (page as unknown as { chrome?: { webview?: WebViewBridge } }).chrome?.webview ?? null
  if (host && bridge) {
    const say = (word: string) => { try { bridge.postMessage(word) } catch { /* the shell has gone */ } }
    let awake = false
    const shell: Shell = {
      kind: 'webview',
      platform: host.platform,
      tv: !!host.tv,
      model: host.model || undefined,
      memory: host.memory || undefined,
      ownPlayer: host.shows?.length ? ownPlayer(host.shows, host.films, say) : undefined,
      about: host.version + (host.model ? ` on ${host.model}` : ''),
      chooseServer: () => say('chooseServer'),
      takeFocus: () => say('focus'),
      // (said only when it changes: the player reports twice a second)
      keepAwake: (on) => { if (on !== awake) { awake = on; say(on ? 'awake:on' : 'awake:off') } },
      buzz: (ms, light, heavy) => say(`buzz:${Math.round(ms)}:${Math.round(light * 100)}:${Math.round(heavy * 100)}`),
      leave: host.platform === 'android' ? () => say('leave') : undefined,
    }
    return { shell, bridge }
  }
  return { shell: null, bridge: null }
}

const VIDEO = 'video:'
const ownPlayer = (shows: string[], films: OwnFilms | undefined, say: (word: string) => void): OwnPlayer => ({
  shows,
  films: films?.video?.length ? films : undefined,
  say: (word) => say(VIDEO + JSON.stringify(word)),
  hear: (fn) => onShellMessage((m) => { if (m.startsWith(VIDEO)) fn(JSON.parse(m.slice(VIDEO.length))) }),
})

const found = find()

/** The shell this page is in, or null in an ordinary browser */
export const shell: Shell | null = found.shell

/** Is there a browser for links to other sites? */
export const canOpenLinks = shell?.kind !== 'webview'
/** Can files be saved to this device and chosen from it? */
export const canUseFiles = shell?.kind !== 'webview'

const listeners = new Set<Listener>()
let away = false
let returned = -Infinity
const hear = (e: { data: unknown }) => {
  if (e.data === 'away') away = true
  if (e.data === 'here') { away = false; returned = performance.now() }
  if (typeof e.data === 'string') listeners.forEach((fn) => fn(e.data as string))
}
found.bridge?.addEventListener('message', hear)
// tv.html outlives this page when it reloads (signing out does that): don't leave a dead listener on it
window.addEventListener('pagehide', (e) => { if (!e.persisted) found.bridge?.removeEventListener?.('message', hear) })

/**
 * Is the controller ours, or has the system something of its own open over the app? (A shell that never says is
 * in front.)
 */
export const inFront = () => !away
/**
 * Are the presses for us? A browser goes on reading the controller while another program is in
 * front; there the page's own focus tells. On a TV it doesn't: the app can be all there is on the
 * screen without the page having the focus, so the shell's word counts.
 */
export const listening = () => shell?.tv ? inFront() : document.hasFocus()
/** The press that closed the system's screen can still turn up here a moment later: it isn't ours either */
export const justReturned = () => performance.now() - returned < 400

/** Hear what the shell says to the page ('back'). Returns a function that stops listening. */
export function onShellMessage (fn: Listener) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

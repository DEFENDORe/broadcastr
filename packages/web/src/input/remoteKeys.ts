// A TV remote's buttons, as the controller's (input/gamepad.ts): plain sums with no page to touch,
// so they can be tested (packages/web/test/remote.test.mjs).
//
// Most remotes have the arrows, OK and Back and little else (no X, Y, shoulders or View), so the
// rest of what a controller does has to be reachable with those: holding OK is the controller's X
// (what you can do with this; info in the player). Remotes that do have more (play / pause, the
// channel buttons) get them too.

/** Held this long (ms), OK is "hold OK" rather than OK: long enough not to happen by accident */
export const OK_HOLD = 500

/** Buttons a held remote button repeats, as a held controller button does */
export const REPEATS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'MediaRewind', 'MediaFastForward'])

const BUTTONS: Record<string, string> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  playpause: 'MediaPlayPause', play: 'MediaPlay', pause: 'MediaPause', stop: 'MediaStop',
  rewind: 'MediaRewind', fastforward: 'MediaFastForward',
  info: 'i', menu: 'Menu', lastchannel: 'LastChannel',
}

/**
 * The controller button (or key) a remote's button stands for. `playing`: something is playing,
 * when the channel buttons change its channel; with nothing playing they page through the list.
 * OK is not here: whether it is OK or "hold OK" is only known when it is let go of (`okFor`).
 */
export function remoteButton (name: string, playing: boolean): string | null {
  if (name === 'channelup') return playing ? 'ChannelUp' : 'PageUp'
  if (name === 'channeldown') return playing ? 'ChannelDown' : 'PageDown'
  return BUTTONS[name] ?? null
}

/** What OK held down this long is: the controller's A, or its X */
export const okFor = (held: number) => held >= OK_HOLD ? 'i' : 'Enter'

/** Reads 'key:ok:down' from the shell: the button, and whether it went down or up */
export function readKey (message: string): { name: string, down: boolean } | null {
  const m = /^key:([a-z]+):(down|up)$/.exec(message)
  return m ? { name: m[1], down: m[2] === 'down' } : null
}

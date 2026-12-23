// The buttons of a phone that is this device's remote (app/driven.ts hears them from the server).
// They go the way of a TV's own remote, as the same messages its shell would send (shell/shell.ts):
// 'key:up:down', 'key:up:up', 'back'. So the highlight, the TV layout and everything that can be held
// work as they do with the remote in hand, in a browser or an app without one too.
//
// The phone says only that a button is still held, every so often; should that stop coming (the
// phone went out of range, or to sleep), it counts as let go.

import type { RemoteKey } from '@broadcastr/core/remote'

/** Not heard for this long (ms), a held button isn't any more: a little more than two of its messages */
const LOST = 1500
const NAMES: Partial<Record<RemoteKey, string>> = {
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  ok: 'ok',
  options: 'info',
}

const listeners = new Set<(message: string) => void>()
export function onDistantKey (fn: (message: string) => void) { listeners.add(fn) }
const say = (message: string) => listeners.forEach((fn) => fn(message))

const held = new Map<string, ReturnType<typeof setTimeout>>()
const letGo = (name: string) => {
  if (!held.has(name)) return
  clearTimeout(held.get(name))
  held.delete(name)
  say(`key:${name}:up`)
}

export function distantKey (how: 'tap' | 'hold' | 'up', key: RemoteKey) {
  if (key === 'back') { if (how === 'tap') say('back'); return }
  const name = NAMES[key]
  if (!name) return
  if (how === 'up') { letGo(name); return }
  if (how === 'tap') {
    letGo(name)
    say(`key:${name}:down`)
    say(`key:${name}:up`)
    return
  }
  // (only one at a time: the other's "let go" may have been lost)
  for (const other of [...held.keys()]) if (other !== name) letGo(other)
  if (!held.has(name)) say(`key:${name}:down`)
  clearTimeout(held.get(name))
  held.set(name, setTimeout(() => letGo(name), LOST))
}

// What is playing, in the few words a mark needs: in the guide, on a channel, on an episode. The same for what
// plays here and for what plays on another device (app/playing.ts has both).

import type { RemoteItem, RemoteState } from '@broadcastr/core/remote'
import { MINUTE } from '@broadcastr/core/lib/util'

export interface Playing {
  kind: RemoteItem['kind']
  /** The channel's, the film's, the episode's … */
  id: string
  /** On a channel: a moment (wall-clock ms) of the programme that plays. 0: whatever is on now. */
  at: number
  /** The device it plays on, when that isn't this one */
  device?: string
}

export function whatPlays (
  item: RemoteItem,
  s: Pick<RemoteState, 'live' | 'timeshift' | 'atLive' | 'position'>,
  device?: string
): Playing {
  // Catch-up: the middle of the programme that was picked. Its beginning and end may be a little off what the
  // guide says by now, and a game's are stretched on purpose.
  // Live and rewound: a minute's precision is plenty, and the guide isn't drawn again for every second
  const at = item.kind === 'catchup' ? (item.start! + item.stop!) / 2
    : s.live && s.timeshift && !s.atLive ? Math.floor(s.position / MINUTE) * MINUTE
    : 0
  return { kind: item.kind, id: item.id, at, device }
}

/** Is it this programme of the channel that plays? */
export const playsIn = (playing: Playing, programme: { start: number, stop: number }, now: number) => {
  const at = playing.at || now
  return programme.start <= at && programme.stop > at
}

// What each player is after, so that changing channel quickly ends on the last channel asked for.
//
// A provider with one stream takes a second or two over every change, and by then the person may be
// three channels further. Only the last one counts: whatever the player asked for before is given
// up (if it is still waiting for a connection) or left (if it got one), before the next one starts.

import type { Tuners } from './tuners'
import { HttpError } from '../http/router'

export interface Wish {
  /** Aborted once the player wants something else, or has gone */
  signal: AbortSignal
  /** The player is on this tuner now. Throws if it has moved on meanwhile. */
  got: (tuner: string, viewer: string) => void
  /** Throws if the player has moved on */
  check: () => void
}

interface Player { turn: number, ctrl: AbortController, tuner?: string, viewer?: string }

/** Players remembered (one per open page); the ones not heard from for longest go first */
const MAX_PLAYERS = 500

export class Players {
  private players = new Map<string, Player>()

  constructor (private tuners: Tuners) {}

  /**
   * A player asks for something else. `turn` counts its requests: one that was overtaken on its way
   * here is refused. `channel`: what it goes to, if that is live.
   */
  wants (who: string, turn: number, channel?: string): Wish {
    const was = this.players.get(who)
    if (was && turn < was.turn) throw superseded()
    was?.ctrl.abort()
    if (was?.tuner && was.viewer) this.tuners.leave(was.tuner, was.viewer, channel)
    const player: Player = { turn, ctrl: new AbortController() }
    this.players.delete(who)
    this.players.set(who, player)
    if (this.players.size > MAX_PLAYERS) this.players.delete(this.players.keys().next().value!)
    const check = () => { if (player.ctrl.signal.aborted) throw superseded() }
    return {
      signal: player.ctrl.signal,
      check,
      got: (tuner, viewer) => {
        check()
        player.tuner = tuner
        player.viewer = viewer
      },
    }
  }

  /** The player went away while it was waiting */
  gone (who: string, wish: Wish) {
    const p = this.players.get(who)
    if (p?.ctrl.signal === wish.signal) p.ctrl.abort()
  }
}

export const superseded = () => new HttpError(409, 'Something else was asked for since.', 'superseded')

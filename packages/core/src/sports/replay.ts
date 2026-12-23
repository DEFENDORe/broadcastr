// A game that is over, watched from the provider's archive (catch-up): on which of the channels that showed it
// that can be done, and from when to when.

import type { Programme } from '../types'
import { isSomethingElse, shows, type WatchOption } from './match'
import { leagueById, type Game } from './espn'
import { canCatchup } from '../lib/catchup'
import { HOUR } from '../lib/util'

const MINUTE = 60_000

/** How many days back the Sports page has games that can still be watched */
export const REPLAY_DAYS = 3
/** How far back games are looked for: from the start of the first of those days, and what was on just before it */
export const REPLAY_SPAN = ((REPLAY_DAYS + 1) * 24 + 2) * HOUR

/** How long a game may take, in hours. A guide says when it should have ended, and overtime is not to be missed. */
const LONGEST: Record<string, number> = { soccer: 2.5, basketball: 3, hockey: 3.5, football: 4, baseball: 4, mma: 6.5 }

/** A programme that shows at least this much of a game shows the game: the talk before and after it doesn't */
const ENOUGH = 45 * MINUTE

const sameTeams = (a: Game, b: Game) =>
  a.league === b.league
  && [a.home.id, a.away.id].sort().join() === [b.home.id, b.away.id].sort().join()

/**
 * Of the channels found for a game that is over (`matchGames`), those it can still be watched on. `games`: all
 * there are, as two teams often meet again the next day and a channel named for a game is then about that one.
 * `guide`: what may have been a game, by guide channel.
 */
export function replaysOf (
  g: Game, found: WatchOption[], games: Game[], guide: Map<string, Programme[]>, now: number
): WatchOption[] {
  if (g.state !== 'post' || /postpone|cancel|suspend/i.test(g.detail)) return []
  const again = !g.fights && games.some((o) => o !== g && o.start > g.start && sameTeams(o, g))
  const longest = (LONGEST[leagueById(g.league)?.sport ?? ''] ?? 3.5) * HOUR
  const out: WatchOption[] = []
  for (const o of found) {
    const p = o.programme
    if (p && !g.fights && shows(g, p) < ENOUGH) continue
    // (a channel with a guide made from its name would have been found by that guide, had it been this game)
    if (o.kind === 'event' && (again || o.channel.epgKey?.startsWith('event|'))) continue
    // Of a network that had the game, but this channel of it showed something else: its guide says so
    if (o.kind === 'network') {
      const on = (guide.get(o.channel.epgKey ?? '') ?? []).filter((x) => shows(g, x) >= ENOUGH)
      if (on.length && on.every((x) => isSomethingElse(g, x, games))) continue
    }
    // A little before the game where no guide says when the broadcast began, or where it is part of a longer one
    const early = g.start - 10 * MINUTE
    const start = p?.start ?? early
    const from = p && p.start >= g.start - 20 * MINUTE ? p.start : early
    const stop = Math.min(now, Math.max(p?.stop ?? 0, g.start + longest))
    if (canCatchup(o.channel, from, now)) out.push({ ...o, live: false, replay: { start, stop, from } })
  }
  return out
}

// A game that runs longer than the guide gave it: overtime, extra innings, a rain delay. The guide's programme
// ends, the next one begins by the clock, and what is on the channel is still the game. So a game the scoreboards
// call live belongs to its channel until they call it over, whatever the guide says is on meanwhile.

/** A programme that ended longer ago than this isn't looked at (ms): no game runs over by more */
export const RUNS_OVER = 4 * 60 * 60_000

/**
 * The game that is still being played at `at` on a channel whose guide has moved on. `list`: the channel's
 * programmes, by time. `gameOf`: the game a programme that starts then is, if it is one. `live`: is that game
 * being played right now? The latest programme that began before `at` and is such a game, or nothing.
 */
export function stillOn (
  list: readonly { start: number, stop: number }[] | undefined,
  at: number,
  gameOf: (start: number) => string | undefined,
  live: (game: string) => boolean
): string | undefined {
  if (!list) return undefined
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i]
    if (p.start >= at) continue
    if (p.stop < at - RUNS_OVER) break
    const game = gameOf(p.start)
    if (game && live(game)) return game
  }
  return undefined
}

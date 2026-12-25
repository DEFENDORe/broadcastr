// The game that is being watched, in numbers, beside the picture (SidePanel.tsx has the frame it shares with what
// TMDB knows of a film or a programme). The controls come and go meanwhile as they always do. The button for it is
// only there while what plays is a game the Sports page knows (the same details as on that page).

import { useEffect, type RefObject } from 'react'
import type { Game } from '@broadcastr/core/sports/espn'
import { epg, findAt } from '../guide/epg'
import { PadKey } from '../ui/ButtonHints'
import { useEpgVersion, useNow } from '../lib/hooks'
import { stillOn } from '../sports/stillOn'
import { gameById, useHidden, useSports, watchSports } from '../sports/store'
import { GameDetails, GameStatsDialog, type StatsKeys } from '../views/sports/GameStats'
import { playingGuide } from './channelGuide'
import { rewoundTo } from './position'
import { OverPage } from './SidePanel'
import { usePlayer } from './state'

/** How long before a programme's start in the guide a game's own programme may begin (ms): a replay is cut wider */
const EARLY = 30 * 60_000

/** The game that is playing, if what plays is one */
export function usePlayingGame (): Game | undefined {
  const now = useNow(5000)
  const item = usePlayer((s) => s.item)
  const guide = usePlayer(playingGuide)
  const rewound = usePlayer(rewoundTo)
  useEpgVersion()
  // (a programme from the archive goes by its own times, and its beginning may not be the guide's to the minute)
  const loose = item?.kind === 'catchup'
  const epgKey = loose ? item.channel.epgKey : guide
  const programme = loose ? item.programme : epgKey ? findAt(epg.get(epgKey), rewound || now) : undefined
  const id = useSports((s) => {
    if (item?.kind === 'catchup' && item.game) return item.game
    if (!epgKey) return undefined
    // A channel: the game that ran over its programme is still the game, until the scoreboards say it has ended
    const over = () => loose ? undefined : stillOn(
      epg.get(epgKey), rewound || now,
      (start) => s.progGame.get(`${epgKey}|${start}`),
      (game) => gameById(game)?.state === 'in'
    )
    if (!programme) return over()
    const at = `${epgKey}|${programme.start}`
    const exact = s.progGame.get(at) ?? s.replayed.get(at)
    if (exact || !loose) return exact ?? over()
    for (const known of [s.progGame, s.replayed]) {
      for (const [key, game] of known) {
        if (!key.startsWith(epgKey + '|')) continue
        const start = Number(key.slice(epgKey.length + 1))
        if (start >= programme.start - EARLY && start < programme.stop) return game
      }
    }
    return undefined
  })
  // (the score moves on without the game becoming another)
  useSports((s) => s.updated)
  return id ? gameById(id) : undefined
}

/** A game that is over is being watched again: how it ended is only said to who asks for it */
function useWatchedAgain (game: Game) {
  const archive = usePlayer((s) => s.item?.kind === 'catchup')
  const guide = usePlayer(playingGuide)
  const now = useNow(5000)
  const rewound = usePlayer(rewoundTo)
  const programme = guide ? findAt(epg.get(guide), rewound || now) : undefined
  const at = programme && `${guide}|${programme.start}`
  // (whoever sees a game to its end on the channel that has it live knows how it ended)
  const again = useSports((s) => !!at && s.replayed.has(at) && !s.progGame.has(at))
  return game.state === 'post' && (archive || again)
}

interface Props {
  game: Game
  close: () => void
  /** The TV layout: what the arrows do to it, while the picture has them */
  keys: RefObject<StatsKeys | null>
  couch: boolean
}

/** Beside the picture, in the big player */
export function StatsColumn ({ game, close, keys, couch }: Props) {
  const hidden = useHidden()
  const again = useWatchedAgain(game)
  // (kept up to date while it is open, as on the Sports page)
  useEffect(() => watchSports(), [])
  return (
    <aside className="gs-side" aria-label={`${game.away.name} at ${game.home.name}: details`}>
      <GameDetails key={game.id} g={game} hidden={again || hidden(game)} again={again} onClose={close} keys={keys} />
      {couch && (
        <div className="pad-hints in-player" aria-hidden="true">
          <span className="pad-hint"><kbd className="pad-btn">◂ ▸</kbd>Teams</span>
          <span className="pad-hint"><kbd className="pad-btn">▴ ▾</kbd>Scroll</span>
          <span className="pad-hint"><PadKey button="B" />Close</span>
        </div>
      )}
    </aside>
  )
}

/** The small player on a page: the Sports page's dialog, over the page */
export function StatsOver ({ game, close }: { game: Game, close: () => void }) {
  const hidden = useHidden()
  const again = useWatchedAgain(game)
  useEffect(() => watchSports(), [])
  return (
    <OverPage>
      <GameStatsDialog key={game.id} g={game} hidden={again || hidden(game)} again={again} onClose={close} />
    </OverPage>
  )
}

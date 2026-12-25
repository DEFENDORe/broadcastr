// More about a programme, from the card of what can be done with it: a game's numbers, as on the Sports page, or
// what TMDB knows of a film or a show, as beside the picture while it is watched (player/AboutPanel.tsx). Over
// the card, which is still there when this closes.

import { useEffect, useRef } from 'react'
import type { Programme } from '@broadcastr/core/types'
import { AboutDialog } from '../../player/AboutPanel'
import { gameById, useHidden, useSports } from '../../sports/store'
import { GameStatsDialog } from '../sports/GameStats'
import type { OnTv } from '@broadcastr/core/lib/tmdb'

/** The game a programme is, if the scoreboards know it */
export function useGameOf (epgKey: string | undefined, start: number | undefined) {
  const id = useSports((s) => (epgKey && start !== undefined ? s.progGame.get(`${epgKey}|${start}`) : undefined))
  useSports((s) => s.updated)
  return id ? gameById(id) : undefined
}

/** What the card calls it, or nothing when there is no more to show */
export const detailsName = (game: unknown, about: OnTv | null | undefined) =>
  game ? 'Game details' : about ? (about.cast.length ? 'Cast and details' : 'Details') : null

export function ProgrammeDetails ({ epgKey, p, about, onClose }: {
  epgKey: string | undefined
  p: Programme
  about: OnTv | null | undefined
  onClose: () => void
}) {
  const game = useGameOf(epgKey, p.start)
  const hidden = useHidden()
  // Back to where it was opened from
  const from = useRef(document.activeElement as HTMLElement | null)
  useEffect(() => () => from.current?.focus?.({ preventScroll: true }), [])
  if (game) return <GameStatsDialog g={game} hidden={hidden(game)} onClose={onClose} />
  if (!about) return null
  return (
    <AboutDialog
      close={onClose}
      about={{
        key: `${about.kind}:${about.tmdbId}`,
        title: about.title,
        // (what the guide says of this showing: an episode's name, mostly)
        sub: p.sub,
        year: about.year,
        vote: about.vote,
        certification: about.certification,
        genres: about.genres,
        tagline: about.tagline,
        overview: p.desc || about.overview,
        poster: about.poster,
        cast: about.cast,
      }}
    />
  )
}

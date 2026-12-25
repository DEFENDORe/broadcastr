// More about a programme, from the card of what can be done with it: a game's numbers, as on the Sports page, or
// what TMDB knows of a film or a show, as beside the picture while it is watched (player/AboutPanel.tsx). Over
// the card, which is still there when this closes.

import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { Programme } from '@broadcastr/core/types'
import { AboutBody } from '../../player/AboutPanel'
import { gameById, useHidden, useSports } from '../../sports/store'
import { GameStatsDialog } from '../sports/GameStats'
import type { OnTv } from '@broadcastr/core/lib/tmdb'

/** What an arrow scrolls by (px) */
const STEP = 140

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
  return <AboutDialog p={p} about={about} onClose={onClose} />
}

function AboutDialog ({ p, about, onClose }: { p: Programme, about: OnTv, onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.focus({ preventScroll: true })
    // Esc, B or a remote's Back closes it, and nothing behind it; up and down read on
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.stopImmediatePropagation()
        e.preventDefault()
        box.current?.querySelector('.ab-body')
          ?.scrollBy({ top: e.key === 'ArrowUp' ? -STEP : STEP, behavior: 'smooth' })
      }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  return createPortal(
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div
        ref={box} className="dialog about-prog ab-in" role="dialog" aria-label={`About ${about.title}`}
        tabIndex={-1} data-nav-scope
      >
        <AboutBody
          close={onClose}
          a={{
            key: `${about.kind}:${about.tmdbId}`,
            title: about.title,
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
      </div>
    </div>,
    document.body,
  )
}

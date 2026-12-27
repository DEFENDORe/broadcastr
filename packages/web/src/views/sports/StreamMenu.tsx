// The streams that show a game: their order, and the menu to choose one from.

import { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { rankOptions, type RankedOption } from '@broadcastr/core/sports/rank'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { useSettings } from '../../app/state'
import { isTopScope } from '../../input/spatial'
import { userCountry } from '../../lib/region'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'

const KIND_LABEL: Record<string, string> = {
  guide: 'Guide',
  event: 'Event channel',
  team: 'Team channel',
  network: 'Broadcaster',
}
/** Why a channel is offered for a game (the tooltip on each stream) */
const KIND_WHY: Record<string, string> = {
  guide: 'its TV guide lists this game',
  event: 'the channel is named for this game',
  team: 'a channel for one of the teams',
  network: "a channel of a network that has this game (its guide doesn't list it, so it is a likely place, not a sure one)",
}

/** Watch options in display order (your country first, quality versions combined) */
export function useRanked (opts: WatchOption[]) {
  const combine = useSettings((s) => s.combineVariants)
  const pref = useSettings((s) => s.qualityPref)
  const home = useSettings((s) => s.homeCountry)
  return useMemo(() => rankOptions(opts, userCountry(), combine, pref), [
    opts, combine, pref, home,
  ]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The streams that show one game, best first, to pick one from. Drawn over the page rather than
 * in the card: the cards are kept out of layout while off screen, which would cut it off.
 */
export function StreamMenu ({ title, note, opts, live, when, marks, mark, tone, onPick, onClose }: {
  title: string, note: string, opts: RankedOption[], live: boolean,
  /** When each shows it, where that differs */
  when?: (o: WatchOption) => string,
  /** Streams that have a reminder or a recording already (channel ids), marked with `mark` */
  marks?: Set<string>, mark?: string, tone?: 'record',
  onPick: (o: WatchOption) => void, onClose: () => void
}) {
  const first = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { first.current?.focus({ preventScroll: true }) }, [])
  // Esc, B or a remote's Back closes it, and nothing behind it
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopScope(box.current)) {
        e.stopPropagation()
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  return createPortal(
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div
        ref={box}
        className={'dialog stream-menu' + (tone ? ' ' + tone : '')}
        role="dialog"
        aria-modal="true"
        aria-label={`Where to watch ${title}`}
        data-nav-scope
      >
        <div className="stream-menu-head">
          <div>
            <h2>{title}</h2>
            <p className="muted small">{note}</p>
          </div>
          {/* (no stop for the arrows, like every dialog's X: a keyboard has Esc, a controller B) */}
          <button className="ib" tabIndex={-1} onClick={onClose} aria-label="Close" title="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="stream-list">
          {opts.map((o, i) => (
            <button key={o.channel.id} ref={i === 0 ? first : undefined} data-nav-default={i === 0 || undefined}
              className={'watch-opt' + (o.live || live ? ' live' : '') + (o.local ? ' local' : '')}
              onClick={() => onPick(o)}
              title={`${o.channel.name}${(o.channel.variants?.length ?? 0) > 1 ? ` (+${o.channel.variants!.length - 1} more streams)` : ''} · ${KIND_LABEL[o.kind]}${o.programme ? ': ' + o.programme.title : ''}\nOffered because ${KIND_WHY[o.kind]}.`}>
              <Logo src={o.channel.logo} name={o.channel.name} />
              <span className="watch-text">
                <span className="watch-name">{o.channel.name}</span>
                {o.programme && (
                  <span className="muted small watch-prog">{when ? `${when(o)} · ` : ''}{o.programme.title}</span>
                )}
              </span>
              <span className="watch-kind">
                {marks?.has(o.channel.id) && <span className="stream-mark">{mark}</span>}
                {o.country && <span className={'cc' + (o.local ? ' local' : '')}>{o.country}</span>}{KIND_LABEL[o.kind]}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}

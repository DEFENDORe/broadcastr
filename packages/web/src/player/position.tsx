// The parts of the player that tick. The position changes twice a second: only these small pieces follow it; the
// controls around them (some thirty buttons) are drawn again only when something about them changes.

import { fmtDuration, clamp } from '@broadcastr/core/lib/util'
import type { Programme } from '@broadcastr/core/types'
import { useNow } from '../lib/hooks'
import { player } from './controller'
import { usePlayer, type PlayerState } from './state'

/**
 * Live TV with a buffer to pause and rewind in: the time being watched, to the quarter minute (at the live edge
 * that is about now). 0 for anything else.
 */
export const rewoundTo = (p: PlayerState) => (p.timeshift && p.live ? Math.floor(p.position / 15_000) * 15_000 : 0)

/**
 * The moment of a channel's past that is being watched (wall-clock ms), to the quarter minute: rewound to, or
 * from the archive. 0 when it is live, and for anything that is no channel.
 */
export const watchedAt = (p: PlayerState) => {
  const it = p.item
  if (it?.kind === 'catchup') {
    // (a game's end is stretched on purpose: it is still that programme)
    const at = Math.min(it.programme.start + p.position * 1000, it.programme.stop - 1)
    return Math.floor(Math.max(it.programme.start, at) / 15_000) * 15_000
  }
  return it?.kind === 'live' && !p.atLive ? rewoundTo(p) : 0
}

/** How far behind live, as "−1:23" */
export function Behind () {
  const secs = usePlayer((p) => Math.max(0, Math.round((p.liveEdge - p.position) / 1000)))
  return <>−{fmtDuration(secs)}</>
}

/** Where a movie or episode has got to, and how long it is (`whole`: the length shows on small players too) */
export function PlayClock ({ whole }: { whole?: boolean }) {
  // (a recording is played as a channel is, and says where it is in milliseconds: its length is in seconds)
  const s = usePlayer((p) => ({
    position: Math.floor(p.position / (p.timeshift ? 1000 : 1)), duration: Math.floor(p.duration),
  }))
  if (whole) return <>{fmtDuration(s.position)} / {fmtDuration(s.duration)}</>
  return <>{fmtDuration(s.position)}<span className="hide-xs"> / {fmtDuration(s.duration)}</span></>
}

/** The thin line along the top of the small player: how far through the movie, or through the programme on live TV */
export function MiniProgress ({ vod, programme }: { vod: boolean, programme?: Programme }) {
  const s = usePlayer((p) => ({ position: p.position, duration: p.duration, timeshift: p.timeshift }))
  const now = useNow(15_000)
  // (a recording's place is in milliseconds, its length in seconds)
  const unit = s.timeshift ? 1000 : 1
  const pct = vod
    ? clamp(s.position / unit / s.duration, 0, 1) * 100
    : programme ? clamp(
      ((s.timeshift ? s.position : now) - programme.start) / (programme.stop - programme.start),
      0, 1
    ) * 100
    : 0
  const seekTo = (e: { currentTarget: HTMLDivElement, clientX: number }) => {
    if (!vod) return
    const r = e.currentTarget.getBoundingClientRect()
    player.goTo(clamp((e.clientX - r.left) / r.width, 0, 1) * s.duration * unit)
  }
  return (
    <div
      className={'mb-progress' + (vod ? ' seek' : '')}
      onClick={seekTo}
      role={vod ? 'slider' : undefined}
      aria-label={vod ? 'Position' : undefined}
      aria-valuenow={vod ? Math.round(pct) : undefined}
    >
      <div style={{ width: pct + '%' }} />
    </div>
  )
}

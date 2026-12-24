// The boxes of the guide: a channel, a programme, and the button back to now.

import { memo, useState, useEffect } from 'react'
import { fmtTime, HOUR } from '@broadcastr/core/lib/util'
import type { Channel } from '@broadcastr/core/types'
import { Logo } from '../ui/Logo'
import { PlayingMark, playingWords } from '../ui/PlayingMark'
import { LOCKED_TIP, versionsTip } from '../ui/tips'
import { Icon } from '../ui/Icon'
import type { Block } from './blocks'

export const ChannelCell = memo(function ChannelCell ({
  row, ch, top, h, narrow, playing, device, focused, onPick, watching, busy,
}: {
  row: number
  ch: Channel
  top: number
  h: number
  narrow: boolean
  /** Something of this channel plays: live, or from its archive */
  playing: boolean
  /** …on this device, when that isn't the one in hand */
  device?: string
  focused: boolean
  onPick: (row: number) => void
  /** Someone on the server is watching / recording it */
  watching?: { viewers: number, recording: boolean }
  /** Its provider has no free connection (only channels already playing can be watched) */
  busy?: boolean
}) {
  const tip = watching
    ? `${ch.name}: ${watching.viewers ? `${watching.viewers} watching on this server` : ''}${watching.recording ? (watching.viewers ? ', and being recorded' : 'being recorded') : ''}. Already open, so watching it too takes no extra provider connection.`
    : busy && !playing ? `${ch.name}: every stream your provider allows is in use. Watch a channel that is already playing, or stop one first.`
      : `${ch.num !== undefined ? ch.num + ' · ' : ''}${ch.name}. Click to watch; click again for full screen.`
  return (
    <div
      className={'g-ch'
        + (narrow ? ' narrow' : '')
        + (playing ? ' playing' : '')
        + (focused ? ' focused' : '')
        + (busy && !watching && !playing ? ' busy' : '')}
      style={{ top, height: h }}
      onClick={() => onPick(row)}
      title={tip}
    >
      <Logo src={ch.logo} name={ch.name} />
      {narrow && <span className="g-ch-name">{ch.name}</span>}
      {!narrow && (
        <div className="g-ch-text">
          {ch.num !== undefined && <span className="g-ch-num">{ch.num}</span>}
          <span className="g-ch-name">
            {ch.locked && <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>}
            {ch.name}
            {(ch.variants?.length ?? 0) > 1 && (
              <span className="ver-pill" title={versionsTip(ch.variants!.map((v) => v.quality ?? v.name))}>
                +
                {ch.variants!.length - 1}
              </span>
            )}
          </span>
        </div>
      )}
      {/* red only means recording; what's playing here gets a play mark */}
      {playing && (
        <span className="g-ch-marks">
          {watching?.recording && (
            <span className="g-ch-rec" aria-label="Recording" title="The server is recording this channel" />
          )}
          <PlayingMark device={device} />
        </span>
      )}
      {watching && !playing && (
        <span className={'g-ch-watch' + (watching.recording ? ' rec' : '')} aria-label={tip} title={tip}>
          {watching.recording && <span className="g-ch-rec" />}
          {watching.viewers > 0 && <><Icon name="users" size={11} />{watching.viewers}</>}
        </span>
      )}
    </div>
  )
})

/**
 * What a programme's cell says when pointed at: the whole title (cells are often too narrow for it), when it is
 * on, and what a click does
 */
function cellTip (block: Block, live: boolean, past: boolean, archive: boolean, playing?: string): string {
  const p = block.p
  if (!p) return 'The guide has nothing for this time. Click to watch the channel.'
  const when = `${fmtTime(p.start)} – ${fmtTime(p.stop)}`
  const does = live ? 'On now: click to watch.'
    : past ? (archive ? 'Already shown: click to watch it from the archive, or for more.' : 'Already shown.')
    : 'Coming up: click to set a reminder or record it.'
  return [p.title + (p.sub ? ' · ' + p.sub : ''), when, playing, does].filter(Boolean).join('\n')
}

export const ProgrammeCell = memo(function ProgrammeCell ({
  row, block, x, w, h, now, cut, kind, focused, flashed, playing, device, loading, archive, remind, record, badge,
  badgeLive, onPick, onMenu,
}: {
  row: number
  block: Block
  x: number
  w: number
  h: number
  now: number
  /** Its title keeps in sight beside the channel names */
  cut: boolean
  /** The kind of programme it is, if that has a colour in the guide */
  kind?: string
  focused: boolean
  flashed?: boolean
  /** It is being watched: live, rewound to, or from the archive */
  playing: boolean
  /** …on this device, when that isn't the one in hand */
  device?: string
  loading: boolean
  archive: boolean
  remind: boolean
  record: boolean
  badge?: string
  badgeLive?: boolean
  /** Both must be the same function on every render, or memo can't skip the cell */
  onPick: (row: number, block: Block, e: React.MouseEvent) => void
  onMenu?: (row: number, block: Block, e: React.MouseEvent) => void
}) {
  const live = block.start <= now && block.stop > now
  const past = block.stop <= now
  const p = block.p
  const cls = 'g-prog'
    + (live ? ' live' : '')
    + (past ? ' past' : '')
    + (focused ? ' focused' : '')
    + (flashed ? ' flashed' : '')
    + (playing ? ' playing' : '')
    + (cut ? ' cut' : '')
    + (!p ? ' filler' : '')
    + (kind ? ' genre-' + kind : '')
    + (archive ? ' archive' : '')
  return (
    <div
      className={cls}
      style={{ left: x, width: w, height: h }}
      onClick={(e) => onPick(row, block, e)}
      onContextMenu={onMenu && ((e) => onMenu(row, block, e))}
      title={loading && !p ? undefined
        : cellTip(block, live, past, archive, playing ? playingWords(device) : undefined)}
    >
      <div className="g-prog-in">
        {p ? (
          <>
            <div className="g-prog-title">
              {playing && <PlayingMark device={device} />}
              {archive && !playing && (
                <Icon
                  name="catchup"
                  size={12}
                  className="g-mark"
                  title="In the provider's archive: it can be watched from the start"
                />
              )}
              {record && <span className="g-rec-dot" title="Set to record: the server records it when it airs" />}
              {remind && (
                <Icon
                  name="bell"
                  size={12}
                  className="g-mark"
                  title="Reminder set: you are told when it is about to start"
                />
              )}
              {p.isNew && (
                <span className="badge" title="A new episode: the guide marks this as its first showing">NEW</span>
              )}
              {p.title}
            </div>
            {h >= 50 && (badge
              ? (
                <div className="g-prog-sub">
                  <span
                    className={'g-score' + (badgeLive ? ' in' : '')}
                    title={badgeLive
                      ? 'The game is on now: this is the score (hide scores on the Sports page)'
                      : 'From the sports schedule for this game'}
                  >
                    {badge}
                  </span>
                </div>
              )
              : <div className="g-prog-sub">{fmtTime(p.start)} – {fmtTime(p.stop)}{p.sub ? ' · ' + p.sub : ''}</div>)}
          </>
        ) : (
          <div className="g-prog-title muted">{loading ? '' : 'No information'}</div>
        )}
      </div>
      {live && p && (
        <div className="g-prog-progress" style={{ width: `${((now - p.start) / (p.stop - p.start)) * 100}%` }} />
      )}
    </div>
  )
})

/** The time button in the corner: the time at the left edge, and which way "now" is. It follows the
 *  exact scroll position on its own, so scrolling doesn't re-render the whole guide for it. */
export function NowButton ({ scroller, tOf, xOf, now, halfHourX, narrow, onClick }: {
  scroller: React.RefObject<HTMLDivElement | null>, tOf: (x: number) => number, xOf: (t: number) => number, now: number,
  halfHourX: () => number, narrow: boolean, onClick: () => void,
}) {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let raf = 0
    const on = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; setLeft(Math.round(el.scrollLeft)) }) }
    on()
    el.addEventListener('scroll', on, { passive: true })
    return () => { el.removeEventListener('scroll', on); if (raf) cancelAnimationFrame(raf) }
  }, [scroller])
  const leftTime = tOf(left)
  const atNow = Math.abs(left - Math.max(0, xOf(now))) < 3
  const atHalf = Math.abs(left - halfHourX()) < 3
  const state = atNow ? 'now' : atHalf ? 'half' : leftTime > now ? 'ahead' : 'behind'
  const t = leftTime + 30_000
  const farDay = state !== 'half' && state !== 'now' && Math.abs(leftTime - now) > 20 * HOUR
  const day = farDay ? new Date(t).toLocaleDateString([], { weekday: 'short' }) : ''
  const icon = <Icon
    name={state === 'ahead' ? 'clockPlus' : state === 'behind' ? 'clockMinus' : state === 'now' ? 'clockLive' : 'clock'}
    size={narrow ? 13 : 16}
  />
  // Live is off-screen: a red arrow points the way back to it (red = the now line)
  const dir = state === 'ahead' ? <span className="g-now-dir left" aria-hidden />
    : state === 'behind' ? <span className="g-now-dir right" aria-hidden />
    : null
  let body: React.ReactNode
  if (!narrow) {
    body = <>
      {state === 'ahead' && dir}
      <span className="g-now-time">{day ? day + ' ' : ''}{fmtTime(t)}</span>
      {icon}
      {state === 'behind' && dir}
    </>
  } else {
    // Phones: the channel column is narrow, so stack: icon/day on top, time + small am/pm below
    const parts = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(new Date(t))
    const clock = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim()
    const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? ''
    body = <>
      <span className="g-now-top">{state === 'ahead' && dir}{day || icon}{state === 'behind' && dir}</span>
      <span className="g-now-time">{clock}{period && <small>{period}</small>}</span>
    </>
  }
  return (
    <button
      className={'g-now-btn ' + state + (narrow ? ' compact' : '')}
      onClick={onClick}
      tabIndex={-1}
      aria-label={state === 'now' ? 'Following live' : 'Jump to now'}
      title={state === 'now' ? 'The guide is at the current time and follows it as it passes'
        : state === 'half' ? 'Line the guide up on the current time (Home)'
        : state === 'ahead' ? 'You have scrolled into the future: back to now (Home)'
        : 'You have scrolled into the past: forward to now (Home)'}
    >
      {body}
    </button>
  )
}

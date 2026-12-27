// A game's details: the score by period, who scored, the teams side by side, and each team's players. Opened
// from its card on the Sports page, drawn over the page as the stream menu is, so the cards themselves stay as
// plain as they are; and from the player, beside the picture, while the game is being watched.

import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { SideKeys } from '../../player/SidePanel'
import { createPortal } from 'react-dom'
import type { Game } from '@broadcastr/core/sports/espn'
import type { GameStats, PlayerTable, Side } from '@broadcastr/core/sports/stats'
import { backend } from '../../backend'
import { glide } from '../../input/glide'
import { isTopScope } from '../../input/spatial'
import { statusOf } from '../../sports/spoilers'
import { Icon } from '../../ui/Icon'
import { TeamLogo } from '../../ui/Logo'

const TABS = ['game', 'away', 'home'] as const

/** Asked for again this often while the game is on (the server keeps one copy for everyone) */
const LIVE_EVERY = 30_000

/** A game's details as a dialog over the page */
export function GameStatsDialog ({ g, hidden, again, onClose }: {
  g: Game
  hidden: boolean
  /** An old game shown again: how it ended is only said when asked */
  again?: boolean
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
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
        className="dialog game-stats"
        role="dialog"
        aria-modal="true"
        aria-label={`${g.away.name} at ${g.home.name}: details`}
        data-nav-scope
      >
        <GameDetails g={g} hidden={hidden} again={again} onClose={onClose} dialog />
      </div>
    </div>,
    document.body,
  )
}

/** An arrow or OK, pressed while the picture has the keys (the TV layout). True: it was for the details. */
export type StatsKeys = SideKeys
/** So far down or up with one press (px) */
const SCROLL = 160

/**
 * What the details are made of: the score, and under it the game or one team's players. For the dialog above,
 * which takes the focus, and beside the picture while the game is being watched, where the player keeps it
 * (player/StatsPanel.tsx).
 */
export function GameDetails ({ g, hidden, again, onClose, dialog, keys }: {
  g: Game
  hidden: boolean
  /** It is over, and is being watched again */
  again?: boolean
  onClose: () => void
  dialog?: boolean
  keys?: RefObject<StatsKeys | null>
}) {
  const [stats, setStats] = useState<GameStats | null>(null)
  const [error, setError] = useState('')
  // With scores hidden, nothing is shown until asked for: every part of this gives the score away
  const [shown, setShown] = useState(!hidden)
  const [tab, setTab] = useState<'game' | Side>('game')
  const first = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!shown) return
    let here = true
    const load = () => backend.gameStats(g.id).then(
      (s) => { if (here) { setStats(s); setError('') } },
      (e) => { if (here) setError((e as Error).message || 'The details could not be fetched.') },
    )
    load()
    const timer = g.state === 'in' ? setInterval(load, LIVE_EVERY) : undefined
    return () => { here = false; clearInterval(timer) }
  }, [g.id, g.state, shown])

  const body = useRef<HTMLDivElement>(null)
  const hasPlayers = !!stats && (stats.players.away.length > 0 || stats.players.home.length > 0)
  // Into it straight away, and onto the tabs once the details have come and brought them
  useEffect(() => {
    if (dialog) (first.current ?? body.current)?.focus({ preventScroll: true })
  }, [dialog, shown, hasPlayers])
  const aim = useRef(0)
  const turnTo = (t: typeof tab) => { setTab(t); aim.current = 0; body.current?.scrollTo(0, 0) }
  useImperativeHandle(keys, () => (key) => {
    if (!shown) { if (key === 'Enter') setShown(true); return key === 'Enter' }
    const el = body.current
    if (el && (key === 'ArrowUp' || key === 'ArrowDown')) {
      // (from where it is going, or a second quick press would be lost)
      const from = Math.abs(aim.current - el.scrollTop) < 2 * SCROLL ? aim.current : el.scrollTop
      const end = el.scrollHeight - el.clientHeight
      aim.current = Math.max(0, Math.min(end, from + (key === 'ArrowUp' ? -SCROLL : SCROLL)))
      glide(el, { top: aim.current })
      return true
    }
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return false
    const i = TABS.indexOf(tab) + (key === 'ArrowLeft' ? -1 : 1)
    if (hasPlayers && TABS[i]) turnTo(TABS[i])
    return true
  })

  return (
    <>
      <div className="gs-head">
        <TeamScore t={g.away} show={shown} />
        <div className="gs-status">
          {g.state === 'in' && <span className="live-tag">LIVE</span>}
          <span className="muted small">{statusOf(g, !shown)}</span>
        </div>
        <TeamScore t={g.home} show={shown} right />
        <button className="ib gs-close" tabIndex={-1} onClick={onClose} aria-label="Close" title="Close">
          <Icon name="close" />
        </button>
      </div>
      {!shown ? (
        <div className="gs-hidden">
          <p className="muted">
            {again ? 'This game is over: the stats show how it ended.'
              : 'Scores are hidden. The details give the score away.'}
          </p>
          <button ref={first} className="btn small" onClick={() => setShown(true)}>
            {again ? 'Show the stats' : 'Show the details'}
          </button>
        </div>
      ) : (
        <>
          {hasPlayers && (
            <div className="seg gs-tabs">
              <button ref={first} className={tab === 'game' ? 'on' : ''} onClick={() => turnTo('game')}>Game</button>
              <button className={tab === 'away' ? 'on' : ''} onClick={() => turnTo('away')}>{g.away.short}</button>
              <button className={tab === 'home' ? 'on' : ''} onClick={() => turnTo('home')}>{g.home.short}</button>
            </div>
          )}
          <div ref={body} className="gs-body" data-nav-lines tabIndex={0}>
            {!stats ? (error ? <p className="error-text">{error}</p> : <div className="spinner inline" />)
              : tab === 'game' ? <Summary g={g} s={stats} />
                : <Players tables={stats.players[tab]} />}
          </div>
        </>
      )}
    </>
  )
}

function TeamScore ({ t, show, right }: { t: Game['home'], show: boolean, right?: boolean }) {
  return (
    <div className={'gs-team' + (right ? ' right' : '') + (show && t.winner ? ' won' : '')}>
      <span className="gs-id"><TeamLogo team={t} /><span className="gs-name">{t.short}</span></span>
      {show && <span className="gs-score">{t.score ?? ''}</span>}
    </div>
  )
}

/** A team's own colour, for the styles to brighten (what came from outside is only taken when it is one) */
const teamColour = (t: Game['home']) =>
  (/^#?[0-9a-f]{6}$/i.test(t.color ?? '') ? { '--team': '#' + t.color!.replace('#', '') } : {}) as CSSProperties

function Summary ({ g, s }: { g: Game, s: GameStats }) {
  const abbr = (side: Side) => g[side].abbr || g[side].short
  // (while it is on, what has just happened is what is looked for)
  const scoring = g.state === 'in' ? [...s.scoring].reverse() : s.scoring
  const empty = !s.periods.length && !s.scoring.length && !s.leaders.length && !s.compare.length
  if (empty) return <p className="muted">ESPN has no details for this game yet.</p>
  return (
    <>
      {s.periods.length > 0 && (
        <table className="gs-lines">
          <thead><tr><th />{s.periods.map((p, i) => <th key={i}>{p}</th>)}<th>T</th></tr></thead>
          <tbody>
            {(['away', 'home'] as const).map((side) => (
              <tr key={side}>
                <th>{abbr(side)}</th>
                {s.lines[side].map((v, i) => <td key={i}>{v}</td>)}
                <td className="gs-total">{g[side].score ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.scoring.length > 0 && (
        <section>
          <h4>Scoring</h4>
          <ol className="gs-scoring">
            {scoring.map((p, i) => (
              <li key={i} className={p.card ? 'card' : ''}>
                <span className="gs-when">{p.when}</span>
                <span className="gs-who">{p.side ? abbr(p.side) : ''}</span>
                <span className="gs-what">{p.card && <span className="gs-red" aria-label="Red card" />}{p.text}</span>
                <span className="gs-after">
                  {p.away !== undefined && p.home !== undefined ? `${p.away}–${p.home}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {s.leaders.length > 0 && (
        <section>
          <h4>Top players</h4>
          <div className="gs-compare">
            {s.leaders.map((l) => (
              <div key={l.label} className="gs-row">
                <span>{l.away ?? '–'}</span>
                <span className="gs-label">{l.label}</span>
                <span>{l.home ?? '–'}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {s.compare.length > 0 && (
        <section>
          <h4>Team stats <span className="muted">{abbr('away')} · {abbr('home')}</span></h4>
          <div className="gs-compare">
            {s.compare.map((c) => {
              // The better of the two stands out: usually the higher, the lower for turnovers and the like
              const a = parseFloat(c.away), h = parseFloat(c.home)
              const more = Number.isFinite(a) && Number.isFinite(h) && a !== h
                ? ((a > h) !== !!c.fewer ? 'away' : 'home')
                : ''
              // ("1/4" is no amount to draw)
              const part = a >= 0 && h >= 0 && a + h > 0 && !/\//.test(c.away + c.home) ? a / (a + h) : undefined
              return (
                <div key={c.label} className="gs-row">
                  <span className={more === 'away' ? 'more' : ''}>{c.away}</span>
                  <span className="gs-label">{c.label}</span>
                  <span className={more === 'home' ? 'more' : ''}>{c.home}</span>
                  {part !== undefined && (
                    <i className="gs-bar" aria-hidden="true">
                      <i style={{ flexGrow: part, ...teamColour(g.away) }} />
                      <i style={{ flexGrow: 1 - part, ...teamColour(g.home) }} />
                    </i>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}
    </>
  )
}

function Players ({ tables }: { tables: PlayerTable[] }) {
  if (!tables.length) return <p className="muted">ESPN has no player numbers for this team yet.</p>
  return (
    <>
      {tables.map((t) => (
        <section key={t.title}>
          <h4>{t.title}</h4>
          <div className="gs-table-wrap">
            <table className="gs-players">
              <thead><tr><th>Player</th>{t.cols.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
              <tbody>
                {t.rows.map((r, i) => (
                  <tr key={i}>
                    <th>{r.name}{r.pos && <span className="muted"> {r.pos}</span>}</th>
                    {r.stats.map((v, j) => <td key={j}>{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  )
}

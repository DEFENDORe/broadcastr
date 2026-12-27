// Activity, in tabs:
//   Now       what's playing on the server right now (admins: every stream, provider connections,
//             running ffmpeg jobs, and the computer's vitals at a glance)
//   Devices   what people watch on, and how much each device is used
//   Server    (admins) live charts of the computer: processor, memory, network, graphics, storage
//   Sign-ins  (admins) who is connected from outside the home, and who signed in or tried to
//   History   continue watching, and watch-time analytics
//   Logs      (admins) the server log and the ffmpeg jobs that finished lately

import { posterById } from '../data/art'
import { useState, useEffect, useRef } from 'react'
import { analytics, clearHistory, fmtWatch, type Analytics, type TopEntry, type Who } from '../data/stats'
import { useIsAdmin } from '../app/state'
import { useAsync, useDataVersion } from '../lib/hooks'
import { backend } from '../backend'
import { player } from '../player/controller'
import { openTitle } from '../app/nav'
import { goToNowPlaying } from '../app/nowPlaying'
import { ContinueRow } from '../ui/ContinueRow'
import { DockHero } from '../ui/DockHero'
import { Logo, Poster } from '../ui/Logo'
import { Failed } from '../ui/Failed'
import { Icon } from '../ui/Icon'
import { useShoulders } from '../input/gamepad'
import { fmtTime } from '@broadcastr/core/lib/util'
import { NowPanel } from './activity/NowPanel'
import { RecentJobs } from './activity/FfmpegJobs'
import { LogViewer } from './activity/LogViewer'
import { PlaysTable } from './activity/PlaysTable'
import { ServerTab, Vitals } from './activity/ServerTab'
import { DevicesTab } from './activity/DevicesTab'
import { SignInsTab } from './activity/SignInsTab'

const KIND_COLORS = { live: '#4a90e2', movie: '#b05cff', series: '#2fbf71', other: '#8a93a6' } as const
const KIND_NAMES = { live: 'Live TV', movie: 'Movies', series: 'Series', other: 'Recordings' } as const

type Tab = 'now' | 'devices' | 'signins' | 'server' | 'history' | 'logs'
const TABS: { id: Tab, label: string, icon: string, admin?: boolean, tip?: string }[] = [
  { id: 'now', label: 'Now', icon: 'live2', tip: 'What is playing and recording on the server right now' },
  {
    id: 'devices',
    label: 'Devices',
    icon: 'devices',
    tip: 'What people watch on, how much each device is used, and how well it plays there',
  },
  {
    id: 'signins',
    label: 'Sign-ins',
    icon: 'lock',
    admin: true,
    tip: 'Who is connected from outside your home, and who signed in or tried to',
  },
  {
    id: 'server',
    label: 'Server',
    icon: 'server',
    admin: true,
    tip: "The server's processor, memory, network and disk over time",
  },
  { id: 'history', label: 'History', icon: 'chart', tip: 'What has been watched, and for how long' },
  {
    id: 'logs',
    label: 'Logs',
    icon: 'list',
    admin: true,
    tip: "The server's own log: useful when something won't play",
  },
]
let lastTab: Tab = (() => {
  try { return (sessionStorage.getItem('bcr.activity.tab') as Tab) || 'now' } catch { return 'now' }
})()

export function ActivityView () {
  const admin = useIsAdmin()
  // A controller's LB / RB step through the tabs
  useShoulders((by) => { const next = tabs[tabs.findIndex((t) => t.id === shown) + by]; if (next) setTab(next.id) })
  const [tab, setTabState] = useState<Tab>(lastTab)
  const setTab = (t: Tab) => {
    lastTab = t
    setTabState(t)
    try { sessionStorage.setItem('bcr.activity.tab', t) } catch { /* storage off */ }
  }
  const tabs = TABS.filter((t) => admin || !t.admin)
  const shown = tabs.some((t) => t.id === tab) ? tab : 'now'
  // With the highlight on the tabs, LB / RB take it along to the new one
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (row.current?.contains(document.activeElement)) {
      row.current.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
    }
  }, [shown])
  return (
    <div className="dock-view">
      <DockHero />
      <div className="page activity" data-nav-read>
        <div className="activity-head">
          <h1>Activity</h1>
          <div
            ref={row}
            className="act-tabs"
            role="tablist"
            aria-label="Activity"
            data-nav-group="activity-tabs"
            data-nav-entry="chosen"
            data-nav-default
          >
            {tabs.map((t) => (
              <button
                title={t.tip}
                key={t.id}
                role="tab"
                aria-selected={shown === t.id}
                className={'act-tab' + (shown === t.id ? ' on' : '')}
                onClick={() => setTab(t.id)}
              >
                <Icon name={t.icon} size={16} />{t.label}
              </button>
            ))}
          </div>
        </div>
        {shown === 'now' && <NowPanel vitals={admin ? <Vitals onOpen={() => setTab('server')} /> : undefined} />}
        {shown === 'devices' && <DevicesTab />}
        {shown === 'signins' && <SignInsTab />}
        {shown === 'server' && <ServerTab />}
        {shown === 'history' && <History />}
        {shown === 'logs' && <><PlaysTable /><LogViewer /><RecentJobs /></>}
      </div>
    </div>
  )
}

function History () {
  const v = useDataVersion('plays', 'progress')
  const admin = useIsAdmin()
  // Admins can see everyone's watching (and pick one profile)
  const [scope, setScopeState] = useState<'me' | 'everyone'>(() => {
    try {
      return localStorage.getItem('broadcastr.statsScope') === 'everyone' ? 'everyone' : 'me'
    } catch {
      return 'me'
    }
  })
  const setScope = (s: 'me' | 'everyone') => {
    setScopeState(s)
    setOnly(undefined)
    try { localStorage.setItem('broadcastr.statsScope', s) } catch { /* ignore */ }
  }
  const [only, setOnly] = useState<string | undefined>()
  const everyone = admin && scope === 'everyone'
  // Other people's watching doesn't send this device updates: refresh every minute
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!everyone) return
    const t = setInterval(() => setTick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [everyone])
  const [a, , failed] = useAsync(
    () => analytics(everyone ? 'everyone' : 'me', only),
    [v, everyone, only, tick],
    null as Analytics | null
  )
  const [confirm, setConfirm] = useState(false)
  const onlyName = only ? a?.byUser.find((w) => w.id === only)?.name : undefined

  return (
    <>
        <ContinueRow />
        {admin && (
          <div className="stats-scope">
            <h2>Watch history</h2>
            <div className="seg small">
              <button
                title="Only what this profile watched"
                aria-pressed={!everyone}
                className={!everyone ? 'on' : ''}
                onClick={() => setScope('me')}
              >
                Just me
              </button>
              <button
                title="Every profile on this server (admins only)"
                aria-pressed={everyone}
                className={everyone ? 'on' : ''}
                onClick={() => setScope('everyone')}
              >
                Everyone
              </button>
            </div>
            {onlyName && (
              <button className="who-filter" onClick={() => setOnly(undefined)} title="Show everyone">
                {onlyName}
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        )}
        {everyone && a && a.byUser.length > 0 && <WhoList list={a.byUser} only={only} setOnly={setOnly} />}
        {failed && !a && <Failed failed={failed} what="The history" />}
        {a && a.all.plays === 0 && (
          <div className="empty-card">
            <Icon name="chart" size={36} />
            <p>
              {everyone
                ? 'Nobody has watched anything yet.'
                : 'Nothing watched yet. Your watch time, most-watched channels, movies and shows will show up here.'}
            </p>
          </div>
        )}
        {a && a.all.plays > 0 && (
          <>
            <div className="stat-tiles">
              <Tile label="Last 7 days" value={fmtWatch(a.week.seconds)} sub={`${a.week.plays} plays`} />
              <Tile label="Last 30 days" value={fmtWatch(a.month.seconds)} sub={`${a.month.plays} plays`} />
              <Tile
                label="All time"
                value={fmtWatch(a.all.seconds)}
                sub={`${a.all.plays} plays${a.firstPlay ? ' since ' + new Date(a.firstPlay).toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''}`}
              />
              <Tile
                label="Streak"
                value={`${a.streak} day${a.streak === 1 ? '' : 's'}`}
                sub="in a row with something watched"
              />
            </div>

            <section className="card-section">
              <div className="section-head"><h2>Last 30 days</h2><Legend a={a} /></div>
              <DayChart a={a} />
            </section>

            <div className="activity-cols">
              <TopList title="Most watched channels" list={a.topChannels} kind="live" showWho={everyone && !only} />
              <TopList title="Most watched movies" list={a.topMovies} kind="movie" showWho={everyone && !only} />
              <TopList title="Most watched shows" list={a.topSeries} kind="series" showWho={everyone && !only} />
              <section className="card-section">
                <h2>{everyone && !only ? 'When people watch' : 'When you watch'}</h2>
                <HourChart hours={a.hours} />
              </section>
            </div>

            <section className="card-section">
              <h2>Recently played</h2>
              <div className="recent-list">
                {a.recent.map((p) => (
                  <div key={p.id} className="recent-row">
                    <span className="recent-time muted small">
                      {new Date(p.started).toLocaleDateString([], {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric',
                      })} {fmtTime(p.started)}
                    </span>
                    <span
                      className="dot"
                      style={{
                        background: KIND_COLORS[p.kind === 'live' || p.kind === 'catchup' ? 'live'
                          : p.kind === 'movie' ? 'movie'
                          : p.kind === 'episode' ? 'series'
                          : 'other'],
                      }}
                    />
                    {everyone && p.userName && (
                      <span className="who-chip" style={{ background: p.userColor }}>{p.userName}</span>
                    )}
                    <span className="recent-title">
                      {p.title}
                      {p.sub ? <span className="muted"> · {p.sub}</span> : null}
                    </span>
                    {p.client && <span className="recent-client muted small" title="Watched on">{p.client}</span>}
                    <span className="muted small">{fmtWatch(p.seconds)}</span>
                  </div>
                ))}
              </div>
              {!everyone && <div className="row end">
                {confirm
                  ? (
                    <>
                      <span className="muted small">Delete all watch history? (Playback positions are kept.)</span>
                      <button className="btn danger small" onClick={() => { clearHistory(); setConfirm(false) }}>
                        Delete
                      </button>
                      <button className="btn ghost small" onClick={() => setConfirm(false)}>Cancel</button>
                    </>
                  )
                  : (
                    <button
                      title="Delete the list of what was watched. Where you stopped in each movie and episode is kept."
                      className="btn ghost small"
                      onClick={() => setConfirm(true)}
                    >
                      <Icon name="trash" size={14} />
                      Clear history
                    </button>
                  )}
              </div>}
            </section>
          </>
        )}
    </>
  )
}

const Tile = ({ label, value, sub }: { label: string, value: string, sub: string }) => (
  <div className="stat-tile">
    <div className="muted small">{label}</div>
    <div className="stat-value">{value}</div>
    <div className="muted small">{sub}</div>
  </div>
)

function Legend ({ a }: { a: Analytics }) {
  const total = Object.values(a.byKind).reduce((x, y) => x + y, 0) || 1
  return (
    <div className="legend">
      {(Object.keys(KIND_NAMES) as (keyof typeof KIND_NAMES)[]).filter((k) => a.byKind[k] > 0).map((k) => (
        <span key={k}>
          <span className="dot" style={{ background: KIND_COLORS[k] }} />
          {KIND_NAMES[k]} {Math.round((a.byKind[k] / total) * 100)}
          %
        </span>
      ))}
    </div>
  )
}

function DayChart ({ a }: { a: Analytics }) {
  const max = Math.max(30, ...a.days.map((d) => d.live + d.movie + d.series + d.other))
  return (
    <div className="day-chart" role="img" aria-label="Minutes watched per day for the last 30 days">
      {a.days.map((d) => {
        const total = d.live + d.movie + d.series + d.other
        const date = new Date(d.day)
        return (
          <div
            key={d.day}
            className="day-col"
            title={`${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}: ${fmtWatch(total * 60)}`}
          >
            <div className="day-bar" style={{ height: `${(total / max) * 100}%` }}>
              {(['series', 'movie', 'live', 'other'] as const).map((k) =>
                d[k] > 0 && <div key={k} style={{ flex: d[k], background: KIND_COLORS[k] }} />)}
            </div>
            <span className="day-label">
              {date.getDate() === 1 || date.getDay() === 1
                ? date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })
                : ''}
            </span>
          </div>
        )
      })}
    </div>
  )
}

function HourChart ({ hours }: { hours: number[] }) {
  const max = Math.max(1, ...hours)
  return (
    <div className="hour-chart" role="img" aria-label="Watch time by hour of day">
      {hours.map((s, h) => (
        <div key={h} className="hour-col" title={`${h}:00 – ${fmtWatch(s)}`}>
          <div className="hour-bar" style={{ height: `${Math.max(2, (s / max) * 100)}%`, opacity: s ? 1 : 0.25 }} />
          <span className="day-label">
            {h % 6 === 0 ? (h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`) : ''}
          </span>
        </div>
      ))}
    </div>
  )
}

/** Admins: watch time per profile; pick one to see just their watching */
function WhoList ({ list, only, setOnly }: { list: Who[], only?: string, setOnly: (id: string | undefined) => void }) {
  const max = list[0]?.seconds || 1
  return (
    <section className="card-section">
      <h2>Who's watching</h2>
      <div className="top-list">
        {list.map((w) => (
          <button
            key={w.id}
            className={'top-row who-row' + (only === w.id ? ' on' : '')}
            data-nav
            onClick={() => setOnly(only === w.id ? undefined : w.id)}
            title={only === w.id ? 'Show everyone' : `Show only ${w.name}`}
          >
            <span className="who-avatar" style={{ background: w.color }}>{w.name.slice(0, 1).toUpperCase()}</span>
            <span className="top-text">
              <span className="top-title">
                {w.name}
                <span className="muted small"> · last
                watched {new Date(w.last).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                  {w.clients.length ? ` · on ${w.clients.slice(0, 3).join(', ')}` : ''}
                </span>
              </span>
              <span className="top-bar">
                <span style={{ width: `${(w.seconds / max) * 100}%`, background: w.color || 'var(--accent)' }} />
              </span>
            </span>
            <span className="top-num">
              <b>{fmtWatch(w.seconds)}</b>
              <small className="muted">{w.plays} play{w.plays === 1 ? '' : 's'}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

function TopList ({ title, list, kind, showWho }: {
  title: string
  list: TopEntry[]
  kind: 'live' | 'movie' | 'series'
  showWho?: boolean
}) {
  if (!list.length) return null
  const max = list[0].seconds || 1
  const open = async (e: TopEntry) => {
    if (kind === 'live') {
      const ch = await backend.channel(e.groupId)
      if (!ch) return
      player.play({ kind: 'live', channel: ch }, { mode: 'dock' })
      goToNowPlaying()
    } else if (kind === 'movie') openTitle('movie', e.groupId); else openTitle('series', e.groupId)
  }
  return (
    <section className="card-section">
      <h2>{title}</h2>
      <div className="top-list">
        {list.map((e, i) => (
          <button key={e.groupId} className="top-row" data-nav onClick={() => open(e)}>
            <span className="top-rank muted">{i + 1}</span>
            {kind === 'live'
              ? <Logo src={e.image} name={e.title} />
              : (
                <span className="top-poster">
                  <Poster
                    src={e.image}
                    name={e.title}
                    fallback={() => posterById(kind === 'movie' ? 'movie' : 'series', e.groupId)}
                    prefer={kind === 'series' && backend.tmdbOn()}
                  />
                </span>
              )}
            <span className="top-text">
              <span className="top-title">{e.title}</span>
              {showWho && e.who?.length
                ? (
                  <span className="top-who muted small">
                    {e.who.slice(0, 3).map((w) => w.name).join(', ')}
                    {e.who.length > 3 ? ` +${e.who.length - 3}` : ''}
                  </span>
                )
                : null}
              <span className="top-bar">
                <span style={{ width: `${(e.seconds / max) * 100}%`, background: KIND_COLORS[kind] }} />
              </span>
            </span>
            <span className="top-num">
              <b>{fmtWatch(e.seconds)}</b>
              <small className="muted">{e.plays} play{e.plays === 1 ? '' : 's'}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

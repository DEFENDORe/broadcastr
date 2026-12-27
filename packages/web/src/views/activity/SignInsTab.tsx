// Activity → Sign-ins (admins): which devices are connected from outside the home, and who signed in or tried
// to, from where and how it went. The same thing again from one address within minutes is one line.

import { useState } from 'react'
import type { Device, SignIn, SignInWhy } from '@broadcastr/core/types'
import { get } from '../../backend/http'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import { Failed } from '../../ui/Failed'
import { Icon } from '../../ui/Icon'
import { DEVICE_ICONS as ICONS } from '../../ui/remoteParts'
import { BY_OUTSIDE, BY_OUTSIDE_TIP } from '../../ui/tips'

const WEEK = 7 * 86400_000
/** Lines shown at a time: somebody guessing from many addresses makes hundreds */
const STEP = 100
const WHY: Record<SignInWhy, string> = {
  wrong: 'Wrong name or password',
  locked: 'Turned away: too many wrong passwords from this address',
  closed: 'Turned away: the profile is closed to new browsers for now',
  no_password: 'The profile has no password, so it only opens at home',
  wrong_pin: 'Wrong parental PIN',
  app: 'An app with a wrong username or password',
}
type Show = 'all' | 'outside' | 'failed'
const SHOWS: [Show, string][] = [['all', 'All'], ['outside', 'From outside'], ['failed', 'Turned down']]

const when = (t: number, now: number) => {
  const d = new Date(t)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (new Date(now).toDateString() === d.toDateString()) return `Today, ${time}`
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}
/** From out there, and not from a device at home that used the address for out there */
const fromAway = (x: { outside?: boolean, homeIp?: boolean }) => !!x.outside && !x.homeIp

function Where ({ x }: { x: SignIn }) {
  if (x.outside && x.homeIp) return <span className="pill" title={BY_OUTSIDE_TIP}>{BY_OUTSIDE}</span>
  return <span className={'pill' + (x.outside ? ' away' : '')}>{x.outside ? 'Outside' : 'Home'}</span>
}

export function SignInsTab () {
  const version = useDataVersion('signIns', 'devices')
  const tick = useNow(15_000)
  const [list, loading, failed] = useAsync(() => get<SignIn[]>('/api/admin/sign-ins'), [version], [] as SignIn[])
  // (null: not here yet, which is no reason to say that nobody is connected)
  const [got] = useAsync(() => get<Device[]>('/api/devices'), [version, tick], null as Device[] | null)
  const devices = got ?? []
  const [show, setShow] = useState<Show>('all')
  const [limit, setLimit] = useState(STEP)
  const away = devices.filter((d) => fromAway(d) && d.online)
  const lately = devices
    .filter((d) => !away.includes(d) && !d.homeIp && d.outsideAt && tick - d.outsideAt < 30 * 86400_000)
    .sort((a, b) => (b.outsideAt ?? 0) - (a.outsideAt ?? 0))
  const week = list.filter((x) => tick - x.last < WEEK)
  const count = (xs: SignIn[]) => xs.reduce((n, x) => n + x.times, 0)
  const down = week.filter((x) => !x.ok)
  const from = new Set(down.map((x) => x.ip)).size
  const known = list.length > 0 || (!loading && !failed)
  const waiting = failed ? 'couldn’t be loaded' : 'Looking…'
  const shown = list.filter((x) => show === 'all' || (show === 'outside' ? x.outside : !x.ok))
  return (
    <div data-nav-lines className="signins">
      <div className="stat-tiles small">
        <Tile
          label="Away from home now"
          value={got ? String(away.length) : '–'}
          sub={!got ? 'Looking…'
            : away.length ? away.map((d) => d.name).slice(0, 2).join(', ')
            : 'nobody is connected from outside'}
        />
        <Tile
          label="Signed in, 7 days"
          value={known ? String(count(week.filter((x) => x.ok))) : '–'}
          sub={known ? `${count(week.filter((x) => x.ok && fromAway(x)))} of them from outside` : waiting}
        />
        <Tile
          label="Turned down, 7 days"
          value={known ? String(count(down)) : '–'}
          sub={!known ? waiting : down.length
            ? `from ${from} address${from === 1 ? '' : 'es'}`
            : 'no wrong passwords'}
        />
      </div>
      <section className="card-section">
        <div className="section-head"><h3>Connected from outside your home</h3></div>
        {!away.length && !lately.length
          ? <p className="muted small">{got ? 'No device has connected from outside your home in the last 30 days.' : 'Looking…'}</p>
          : (
            <ul className="away-list">
              {[...away, ...lately.slice(0, 12)].map((d) => (
                <li key={d.id}>
                  <span className="device-icon"><Icon name={ICONS[d.kind]} size={20} /></span>
                  <span className="away-name">
                    <b>{d.name}</b>
                    <small>{[d.userName, fromAway(d) ? d.ip : undefined].filter(Boolean).join(' · ')}</small>
                  </span>
                  <span className="away-now">
                    {away.includes(d)
                      ? <span className="pill ok">{d.now.length ? `Watching ${d.now[0].title}` : 'Connected now'}</span>
                      : <span className="muted small">Last from outside: {when(d.outsideAt!, tick)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </section>
      <section className="card-section">
        <div className="section-head">
          <h3>Sign-ins</h3>
          <div className="seg small" role="radiogroup" aria-label="Which sign-ins to show">
            {SHOWS.map(([id, label]) => (
              <button
                key={id}
                role="radio"
                aria-checked={show === id}
                className={show === id ? 'on' : ''}
                onClick={() => { setShow(id); setLimit(STEP) }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {!list.length && failed ? <Failed failed={failed} what="The sign-ins" />
          : !shown.length ? (
            <p className="muted small">
              {list.length ? 'None of that kind.' : loading ? 'Looking…' : 'No sign-ins yet.'}
            </p>
          )
          : (
            <div className="plays-table">
              <table className="dash signin-table">
                <thead><tr><th>When</th><th>Profile</th><th>From</th><th>With</th><th>What happened</th></tr></thead>
                <tbody>
                  {shown.slice(0, limit).map((x) => (
                    <tr key={x.id}>
                      <td>{when(x.last, tick)}</td>
                      <td>
                        {x.profile
                          ? <><i className="signin-dot" style={{ background: x.color }} />{x.profile}</>
                          : <span className="muted">{x.why === 'app' ? 'No profile' : 'A name nobody has'}</span>}
                      </td>
                      <td>
                        <Where x={x} />
                        <span className="signin-ip">{x.ip}</span>
                      </td>
                      <td>
                        {x.agent || <span className="muted">Not said</span>}
                        {x.ok && !x.known && fromAway(x) ? <span className="tag">New here</span> : null}
                      </td>
                      <td>
                        <span className={'pill ' + (x.ok ? 'ok' : 'bad')}>{x.ok ? 'Signed in' : 'Turned down'}</span>
                        {x.times > 1 ? <span className="signin-times">{x.times} times</span> : null}
                        {x.why ? <div className="muted small">{WHY[x.why] ?? x.why}</div> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {shown.length > limit && (
          <button className="btn ghost small signins-more" data-nav onClick={() => setLimit((n) => n + STEP)}>
            Show more ({(shown.length - limit).toLocaleString()} left)
          </button>
        )}
        {/* (a tip is for a mouse: said in full for a finger and a remote) */}
        {shown.slice(0, limit).some((x) => x.homeIp) && (
          <p className="muted small"><b>{BY_OUTSIDE}:</b> {BY_OUTSIDE_TIP}</p>
        )}
        <p className="muted small">
          Kept for three months. What somebody typed is never kept: neither a password nor a name nobody has.
        </p>
      </section>
    </div>
  )
}

const Tile = ({ label, value, sub }: { label: string, value: string, sub: string }) => (
  <div className="stat-tile">
    <div className="muted small">{label}</div>
    <div className="stat-value">{value}</div>
    <div className="muted small">{sub}</div>
  </div>
)

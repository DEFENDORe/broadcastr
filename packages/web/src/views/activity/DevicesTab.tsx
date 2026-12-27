// Activity → Devices: everything people watch on. What it is doing now, how much it has been watched
// on and how much was sent to it, what it can play by itself, and what went wrong there. Picking one
// opens the rest of it, its name, and the way to sign it out.

import { useEffect, useState, type ReactNode } from 'react'
import type { Device, DeviceKind } from '@broadcastr/core/types'
import { get, patch, del } from '../../backend/http'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import { toast, bump, useIsAdmin } from '../../app/state'
import { fmtWatch } from '../../data/stats'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { Failed } from '../../ui/Failed'
import { openRemote } from '../../ui/Remote'
import { DEVICE_ICONS as ICONS } from '../../ui/remoteParts'
import { BY_OUTSIDE, BY_OUTSIDE_TIP } from '../../ui/tips'
import { drive, useRemotes } from '../../app/remotes'
import { useCouch } from '../../input/couch'
import { errMsg, fmtBytes, fmtTime } from '@broadcastr/core/lib/util'
import { CloseX } from '../../ui/CloseX'

const KINDS: Record<DeviceKind, string> = {
  console: 'Console',
  tv: 'TV',
  desktop: 'Computer',
  phone: 'Phone',
  tablet: 'Tablet',
  app: 'Other app',
}
const HOW: Record<string, string> = { direct: 'as it is', remux: 'repackaged', transcode: 'converted' }
const PARTS = [
  ['live', 'Live TV', '#4a90e2'],
  ['movie', 'Movies', '#b05cff'],
  ['series', 'Series', '#2fbf71'],
  ['other', 'Recordings', '#8a93a6'],
] as const

const speed = (bytes: number) => (bytes * 8 / 1e6).toFixed(bytes * 8 > 1e7 ? 0 : 1) + ' Mbit/s'
const sum = (d: Device, what: 'seconds' | 'bytes', days = 30) => d.days.slice(-days).reduce((n, x) => n + x[what], 0)

function ago (t: number, now: number) {
  const m = Math.round((now - t) / 60_000)
  if (m < 2) return 'just now'
  if (m < 60) return `${m} minutes ago`
  if (m < 60 * 24) return `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? '' : 's'} ago`
  if (m < 60 * 24 * 14) return `${Math.round(m / 1440)} day${Math.round(m / 1440) === 1 ? '' : 's'} ago`
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}
/** "Xbox app 0.1.9", "Chrome on Windows": what it is, when its name doesn't say so already */
const whatItIs = (d: Device) =>
  [
    d.app + (d.version ? ' ' + d.version : ''),
    d.os && d.kind !== 'console' ? d.os : '',
    d.screen,
  ].filter(Boolean).join(' · ')

export function DevicesTab () {
  const admin = useIsAdmin()
  const version = useDataVersion('devices', 'plays')
  // (what they do changes by the second, how much they did by the minute)
  const tick = useNow(5000)
  const [list, loading, failed] = useAsync(() => get<Device[]>('/api/devices'), [version, tick], [] as Device[])
  const [openId, setOpen] = useState<string | null>(null)
  const open = list.find((d) => d.id === openId)
  const used = list.filter((d) => sum(d, 'seconds') > 0).sort((a, b) => sum(b, 'seconds') - sum(a, 'seconds'))
  const total = used.reduce((n, d) => n + sum(d, 'seconds'), 0)
  const active = list.filter((d) => d.now.length)

  if (failed && !list.length) return <Failed failed={failed} what="The devices" />
  if (!list.length) return <div className="now-empty muted">{loading ? 'Looking…' : 'No devices yet.'}</div>
  return (
    <div data-nav-lines className="devices">
      <div className="stat-tiles small">
        <Tile
          label="Devices"
          value={String(list.length)}
          sub={`${list.filter((d) => d.online).length} connected now`}
        />
        <Tile
          label="Watching now"
          value={String(active.length)}
          sub={active.length ? speed(active.reduce((n, d) => n + d.rate, 0)) + ' in all' : 'nothing is playing'}
        />
        <Tile
          label="Watched, 30 days"
          value={fmtWatch(total)}
          sub={used.length ? `most on ${used[0].name}` : 'nothing yet'}
        />
        <Tile
          label="Data sent, 30 days"
          value={fmtBytes(list.reduce((n, d) => n + sum(d, 'bytes'), 0))}
          sub="from this server to devices"
        />
      </div>
      {used.length > 1 && <Shares list={used} total={total} />}
      <div className="device-grid" data-nav-group="devices">
        {list.map((d) => <DeviceCard key={d.id} d={d} now={tick} who={admin} onOpen={() => setOpen(d.id)} />)}
      </div>
      <p className="muted small">
        Watch time and data are of the last 30 days. {admin ? 'You see everyone\'s devices.' : 'You see your own devices.'}
      </p>
      {open && <DeviceDialog d={open} now={tick} onClose={() => setOpen(null)} />}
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

/** Who gets how much of the watching: one bar, cut into devices */
function Shares ({ list, total }: { list: Device[], total: number }) {
  const shown = list.slice(0, 6)
  return (
    <section className="card-section device-shares">
      <h2>Where it is watched</h2>
      <div
        className="share-bar"
        role="img"
        aria-label={shown.map((d) => `${d.name} ${Math.round(sum(d, 'seconds') / total * 100)}%`).join(', ')}
      >
        {shown.map((d, i) => (
          <span
            key={d.id}
            style={{ flexGrow: sum(d, 'seconds'), opacity: 1 - i * 0.14 }}
            title={`${d.name}: ${fmtWatch(sum(d, 'seconds'))}`}
          />
        ))}
      </div>
      <div className="share-names">
        {shown.map((d, i) => (
          <span key={d.id}>
            <i style={{ opacity: 1 - i * 0.14 }} />
            {d.name} <b>{Math.round(sum(d, 'seconds') / total * 100)}%</b>
          </span>
        ))}
      </div>
    </section>
  )
}

function DeviceCard ({ d, now, who, onOpen }: { d: Device, now: number, who: boolean, onOpen: () => void }) {
  const most = Math.max(1800, ...d.days.slice(-14).map((x) => x.seconds))
  return (
    <button
      className={'device-card' + (d.now.length ? ' on' : '')}
      data-nav
      data-nav-id={d.id}
      onClick={onOpen}
      title={`More about ${d.name}`}
    >
      <span className="device-top">
        <span className="device-icon"><Icon name={ICONS[d.kind]} size={22} /></span>
        <span className="device-name">
          <b>{d.name}</b>
          <small>
            {[
              d.current && 'This device',
              d.outside && d.online && (d.homeIp ? BY_OUTSIDE : 'Away from home'),
              d.named || d.model ? whatItIs(d) : d.screen,
              who && d.userName,
            ].filter(Boolean).join(' · ')}
          </small>
        </span>
        <span
          className={'device-dot' + (d.online ? ' on' : '')}
          title={d.online ? 'Connected now' : `Last seen ${ago(d.seen, now)}`}
        />
      </span>
      <span className="device-now">
        {d.now.length
          ? (
            <>
              <Icon name="play" size={13} />
              <span>{d.now.map((n) => n.title).join(', ')}</span>
              <em>{speed(d.rate)}</em>
            </>
          )
          : <span className="muted">{d.online ? 'Connected, nothing playing' : `Last seen ${ago(d.seen, now)}`}</span>}
      </span>
      <span className="device-days" aria-hidden="true">
        {d.days.slice(-14).map((x) => (
          <i
            key={x.day}
            className={x.seconds ? 'used' : ''}
            style={{ height: `${Math.max(6, x.seconds / most * 100)}%` }}
            title={`${new Date(x.day).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}: ${fmtWatch(x.seconds)}`}
          />
        ))}
      </span>
      <span className="device-nums">
        <span><b>{fmtWatch(sum(d, 'seconds'))}</b><small>watched</small></span>
        <span><b>{fmtBytes(sum(d, 'bytes'))}</b><small>data</small></span>
        <span className={d.problems ? 'bad' : ''}>
          <b>{d.problems}</b>
          <small title="Times the player had to help itself in the last seven days">hiccups</small>
        </span>
      </span>
    </button>
  )
}

const Fact = ({ name, children }: { name: string, children: ReactNode }) =>
  children ? <><dt>{name}</dt><dd>{children}</dd></> : null

function DeviceDialog ({ d, now, onClose }: { d: Device, now: number, onClose: () => void }) {
  const [name, setName] = useState(d.named ? d.name : '')
  useEffect(() => setName(d.named ? d.name : ''), [d.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const total = PARTS.reduce((n, [k]) => n + d.byKind[k], 0)
  const rename = async () => {
    try {
      await patch(`/api/devices/${d.id}`, { name })
      bump(['devices'])
      toast(name.trim() ? `Now called ${name.trim()}.` : 'Back to its own name.')
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }
  // One of this profile's, with broadcastr open on it
  const couch = useCouch()
  const open = useRemotes((s) => s.devices.find((x) => x.id === d.id))
  const remove = async () => {
    if (!await ask(`Sign ${d.name} out and forget it? What was watched on it stays in the history.`, 'Sign it out', 'danger')) {
      return
    }
    try {
      await del(`/api/devices/${d.id}`)
      bump(['devices'])
      toast(`${d.name} is signed out.`)
      onClose()
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog device-dialog" role="dialog" aria-label={d.name} data-nav-scope data-nav-lines>
        <CloseX onClose={onClose} />
        <div className="device-top">
          <span className="device-icon"><Icon name={ICONS[d.kind]} size={24} /></span>
          <span className="device-name">
            <b>{d.name}</b>
            <small>{d.online ? 'Connected now' : `Last seen ${ago(d.seen, now)}`}</small>
          </span>
        </div>
        {d.now.map((n) => (
          <div key={n.title} className="device-now">
            <Icon name="play" size={13} />
            <span>{n.title}</span>
            <em>{HOW[n.how] ?? n.how} · {speed(d.rate)}</em>
          </div>
        ))}

        <label>
          Name
          <span className="row nowrap">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isTrusted) void rename() }}
              placeholder={d.named ? '' : d.name}
              maxLength={40}
            />
            <button
              className="btn ghost"
              onClick={() => void rename()}
              disabled={name.trim() === (d.named ? d.name : '')}
            >
              Save
            </button>
          </span>
          </label>

        {total > 0 && (
          <div>
            <h3>Last 30 days: {fmtWatch(total)}</h3>
            <div className="share-bar kinds">
              {PARTS.filter(([k]) => d.byKind[k] > 0).map(([k, label, color]) => (
                <span
                  key={k}
                  style={{ flexGrow: d.byKind[k], background: color }}
                  title={`${label}: ${fmtWatch(d.byKind[k])}`}
                />
              ))}
            </div>
            <div className="share-names">
              {PARTS.filter(([k]) => d.byKind[k] > 0).map(([k, label, color]) => (
                <span key={k}><i style={{ background: color }} />{label} <b>{fmtWatch(d.byKind[k])}</b></span>
              ))}
            </div>
          </div>
        )}

        <dl className="kv">
          <Fact name="What it is">{[KINDS[d.kind], whatItIs(d)].filter(Boolean).join(' · ')}</Fact>
          <Fact name="Model">{d.model}</Fact>
          <Fact name="Profile">{d.userName}</Fact>
          <Fact name="Plays by itself">{d.can?.length ? 'H.264, ' + d.can.join(', ') : undefined}</Fact>
          <Fact name="Data, 30 days">
            {fmtBytes(sum(d, 'bytes'))} <span className="muted">({fmtBytes(sum(d, 'bytes', 1))} today)</span>
          </Fact>
          <Fact name="Address">
            {d.ip}{d.outside && !d.homeIp ? ' (outside your home)' : ''}
            {d.homeIp && <span className="muted"> {BY_OUTSIDE}. {BY_OUTSIDE_TIP}</span>}
          </Fact>
          <Fact name="Last from outside">
            {d.outsideAt && !d.outside
              ? new Date(d.outsideAt).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })
              : undefined}
          </Fact>
          <Fact name="First seen">
            {new Date(d.first).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}
          </Fact>
        </dl>

        {d.recent.length > 0 && (
          <div><h3>Watched lately</h3>
            {d.recent.map((p) => (
              <div key={p.started + p.title} className="device-line">
                <span>{p.title}{p.sub && <span className="muted"> · {p.sub}</span>}</span>
                <small>
                  {new Date(p.started).toLocaleDateString([], {
                    weekday: 'short',
                  })} {fmtTime(p.started)} · {fmtWatch(p.seconds)}
                </small>
              </div>
            ))}
          </div>
        )}
        {d.lastProblems.length > 0 && (
          <div><h3>Playback hiccups</h3>
            <p className="muted small">
              The player deals with these by itself. Many of them on one device point at its network; many on
              one channel, at the provider.
            </p>
            {d.lastProblems.slice(0, 6).map((p) => (
              <div key={p.at + p.what} className="device-line">
                <span>{p.title || 'Something'} <span className="muted">{p.what}</span></span>
                <small>{ago(p.at, now)}</small>
              </div>
            ))}
          </div>
        )}
        <div className="row end">
          {!d.current && <button className="btn danger" onClick={() => void remove()}>Sign out</button>}
          <span className="grow" />
          {open && !couch && (
            <button
              className="btn ghost"
              onClick={() => {
                onClose()
                drive(open)
                openRemote()
              }}
              title="Control it from here: this device is its remote, and what you pick plays there"
            >
              <Icon name="remote" size={16} />
              Remote
            </button>
          )}
          <button className="btn" data-nav-default onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}

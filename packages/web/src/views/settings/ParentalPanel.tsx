// Settings → Parental controls: the PIN, and which channels and categories it locks.

import { useState } from 'react'
import type { User } from '@broadcastr/core/types'
import { toast, bump, appStore } from '../../app/state'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { get, post, ApiError } from '../../backend/http'
import { askPin } from '../../ui/PinPrompt'
import { SearchField } from '../../ui/SearchField'
import { Icon } from '../../ui/Icon'
import { errMsg } from '@broadcastr/core/lib/util'
import { isCategoryKey } from '@broadcastr/core/prefs'
import { Row, Group } from './parts'

interface ParentalInfo {
  pin: boolean
  unlocked: boolean
  locks?: {
    groups: { key: string, name: string, kind: string, source?: string }[]
    channels: { id: string, name: string, group?: string }[]
  }
}

/** Keeps the app's idea of "is there a PIN" in step (sign-in and the Lock buttons use it) */
const notePin = (pin: boolean) => {
  const s = appStore.get().server
  if (s) appStore.set({ server: { ...s, parentalPin: pin } })
}

export function ParentalPanel () {
  const v = useDataVersion('parental', 'users')
  const [tick, setTick] = useState(0)
  const reload = () => setTick((t) => t + 1)
  const [info] = useAsync(() => get<ParentalInfo>('/api/parental'), [v, tick], null as ParentalInfo | null)
  const [users] = useAsync(() => get<User[]>('/api/users'), [v], [] as User[])
  if (!info) return <div className="spinner inline" />
  const kids = users.filter((u) => u.kids)
  return (
    <>
      <section className="card-section">
        <h2>How it works</h2>
        <p className="muted">
          The parental PIN is a short number that only grown-ups know, like the PIN on a cable box. Once it's set:
        </p>
        <ul className="muted parental-how">
          <li>
            <b>
              Locked channels and categories
            </b> ask for the PIN before they play. A right PIN unlocks them on that device for an hour. Apps
            that connect to broadcastr (TiviMate, Plex and so on) aren't offered locked things at all.
          </li>
          <li>
            <b>
              Kids profiles
            </b> can't switch into a grown-up profile without the PIN (or that profile's own password), so
            they can't just undo the limits.
          </li>
          <li>
            <b>
              Kids profiles
            </b> never see adult categories, and can be limited to movies and shows up to a rating such as PG.
          </li>
        </ul>
      </section>

      <PinGroup info={info} onChange={() => { reload() }} />

      {info.pin && (
        <>
          <Group title="Locked channels">
            {!info.locks?.channels.length && (
              <p className="muted small">
                No channels locked. To lock one, open it in the Live TV guide and choose <b>Lock</b>
                .
              </p>
            )}
            <div className="parental-list">
              {info.locks?.channels.map((c) => (
                <div key={c.id} className="parental-row">
                  <Icon name="lock" size={16} />
                  <div className="grow">
                    <div>{c.name}</div>
                    {c.group && <div className="muted small">{c.group}</div>}
                  </div>
                  <LockToggle kind="channel" id={c.id} name={c.name} locked onDone={reload} />
                </div>
              ))}
            </div>
          </Group>
          <CategoryLocks locked={info.locks?.groups ?? []} onDone={reload} />
        </>
      )}

      <Group
        title="Kids profiles"
        right={
          <button
            className="btn ghost small"
            title="Add a kids profile, or change what one may watch"
            onClick={() => import('../../app/nav').then((m) => m.settingsSection.set('users'))}
          >
            Edit profiles
          </button>
        }
      >
        {!kids.length && (
          <p className="muted small">
            No kids profiles yet. In Profiles, edit or add a profile and turn on <b>Kids profile</b>.
          </p>
        )}
        <div className="parental-list">
          {kids.map((u) => (
            <div key={u.id} className="parental-row">
              <span className="avatar" style={{ background: u.color }}>{u.name.slice(0, 1).toUpperCase()}</span>
              <div className="grow">
                <div>{u.name}</div>
                <div className="muted small">
                  {u.maxRating
                    ? `Movies and shows up to ${['', 'G / TV-G', 'PG / TV-PG', 'PG-13 / TV-14'][u.maxRating]}${u.allowUnrated ? ', plus unrated ones' : ', unrated ones hidden'}`
                    : 'Adult categories hidden, any rating'}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Group>
    </>
  )
}

function PinGroup ({ info, onChange }: { info: ParentalInfo, onChange: () => void }) {
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [current, setCurrent] = useState('')
  const [mode, setMode] = useState<'change' | 'off' | null>(null)
  const digits = (s: string) => s.replace(/\D/g, '').slice(0, 8)
  const save = async (next: string | null) => {
    try {
      const r = await post<{ pin: boolean }>('/api/parental/pin', { pin: next, current: current || undefined })
      notePin(r.pin)
      bump(['parental', 'channels', 'groups', 'movies', 'series'])
      toast(
        next
          ? (info.pin ? 'PIN changed.' : 'Parental PIN set. You can now lock channels and categories.')
          : 'Parental controls are off. Every lock was removed.'
      )
      setPin(''); setAgain(''); setCurrent(''); setMode(null)
      onChange()
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const pinInput = (value: string, set: (v: string) => void, label: string) => (
    <input
      type="password"
      inputMode="numeric"
      autoComplete="off"
      value={value}
      placeholder={label}
      aria-label={label}
      onChange={(e) => set(digits(e.target.value))}
    />
  )
  const valid = pin.length >= 4 && pin === again
  return (
    <Group
      title="Parental PIN"
      right={info.pin ? <span className="pill ok">On</span> : <span className="pill">Off</span>}
    >
      {!info.pin && (
        <>
          <p className="muted small">
            Choose 4 to 8 digits that the kids won't guess (not a birthday). If you forget it, an admin can
            turn parental controls off and set a new one, but every lock is removed.
          </p>
          <div className="pin-form">
            {pinInput(pin, setPin, 'New PIN')}
            {pinInput(again, setAgain, 'Type it again')}
            <button className="btn" disabled={!valid} onClick={() => void save(pin)}>Set PIN</button>
          </div>
          {pin.length >= 4 && again.length >= pin.length && pin !== again && (
            <p className="error-text small">The two PINs don't match.</p>
          )}
        </>
      )}
      {info.pin && (
        <>
          <Row
            label="This device"
            hint={info.unlocked
              ? 'Unlocked: locked channels and categories play without asking, for up to an hour.'
              : 'Locked channels and categories ask for the PIN.'}
          >
            {info.unlocked
              ? (
                <button
                  title="End the unlocked period now: locked things ask for the PIN again straight away"
                  className="btn ghost"
                  onClick={() => post('/api/parental/relock').then(() => { toast('Locked again.'); onChange() })}
                >
                  <Icon name="lock" size={16} />
                  Lock again now
                </button>
              )
              : <span className="pill"><Icon name="lock" size={12} /> Locked</span>}
          </Row>
          {!mode && (
            <div className="row">
              <button
                title="Choose a new PIN (needs the current one)"
                className="btn ghost"
                onClick={() => setMode('change')}
              >
                Change PIN
              </button>
              <button
                title="Remove the PIN and every lock (needs the current PIN)"
                className="btn ghost"
                onClick={() => setMode('off')}
              >
                Turn off parental controls
              </button>
            </div>
          )}
          {mode === 'change' && (
            <div className="pin-form">
              {pinInput(current, setCurrent, 'Current PIN')}
              {pinInput(pin, setPin, 'New PIN')}
              {pinInput(again, setAgain, 'Type it again')}
              <button className="btn" disabled={!valid || current.length < 4} onClick={() => void save(pin)}>
                Change
              </button>
              <button className="btn ghost" onClick={() => setMode(null)}>Cancel</button>
            </div>
          )}
          {mode === 'off' && (
            <div className="pin-form">
              {pinInput(current, setCurrent, 'Current PIN')}
              <button className="btn danger" disabled={current.length < 4} onClick={() => void save(null)}>
                Turn off and remove all locks
              </button>
              <button className="btn ghost" onClick={() => setMode(null)}>Cancel</button>
            </div>
          )}
        </>
      )}
    </Group>
  )
}

/** Lock / unlock one channel or category; taking a lock off asks for the PIN */
function LockToggle ({ kind, id, name, locked, onDone }: {
  kind: 'channel' | 'group'
  id: string
  name: string
  locked: boolean
  onDone: () => void
}) {
  const toggle = async () => {
    const send = (pin?: string) => post('/api/parental/lock', { kind, id, locked: !locked, pin })
    try {
      try { await send() } catch (e) {
        if (!(e instanceof ApiError && e.code === 'pin_required')) throw e
        if (!await askPin(`Unlock ${name}`, (pin) => send(pin), 'Enter the parental PIN to remove the lock.')) return
      }
      bump(['channels', 'groups', 'movies', 'series', 'parental'])
      onDone()
    } catch (e) { toast(errMsg(e), 'error') }
  }
  return locked
    ? (
      <button
        title="Remove the lock: it plays without the PIN again"
        className="btn ghost small"
        onClick={() => void toggle()}
      >
        <Icon name="unlock" size={14} />
        Unlock
      </button>
    )
    : (
      <button
        title="Lock it: it asks for the parental PIN before it plays, and other apps are not offered it"
        className="btn ghost small"
        onClick={() => void toggle()}
      >
        <Icon name="lock" size={14} />
        Lock
      </button>
    )
}

const KIND_NAMES: Record<string, string> = { live: 'Live TV', movie: 'Movies', series: 'Series' }

function CategoryLocks ({ locked, onDone }: {
  locked: NonNullable<ParentalInfo['locks']>['groups']
  onDone: () => void
}) {
  const [kind, setKind] = useState<'live' | 'movie' | 'series'>('live')
  const [q, setQ] = useState('')
  const version = useDataVersion('groups', 'sources', 'mygroups')
  const [groups] = useAsync(
    () => get<{
      key: string
      name: string
      count?: number
      sourceName?: string
      locked?: boolean
    }[]>(`/api/groups?kind=${kind}`),
    [kind, version],
    []
  )
  const lockedKeys = new Set(locked.map((g) => g.key))
  const found = groups.filter((g) =>
    isCategoryKey(g.key)
      && !lockedKeys.has(g.key)
      && (!q || g.name.toLowerCase().includes(q.toLowerCase()))).slice(0, 30)
  return (
    <Group title="Locked categories">
      {!locked.length && (
        <p className="muted small">
          No categories locked. Lock a whole category below, for example a provider's adult or horror groups.
        </p>
      )}
      <div className="parental-list">
        {locked.map((g) => (
          <div key={g.key} className="parental-row">
            <Icon name="lock" size={16} />
            <div className="grow">
              <div>{g.name}</div>
              <div className="muted small">{KIND_NAMES[g.kind] ?? g.kind}{g.source ? ` · ${g.source}` : ''}</div>
            </div>
            <LockToggle kind="group" id={g.key} name={g.name} locked onDone={onDone} />
          </div>
        ))}
      </div>
      <h3 className="builder-sub">Lock a category</h3>
      <div className="row">
        <div className="seg small">
          {(['live', 'movie', 'series'] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
              {KIND_NAMES[k]}
            </button>
          ))}
        </div>
        <SearchField className="grow" value={q} onChange={setQ} placeholder={`Find a ${KIND_NAMES[kind]} category…`} />
      </div>
      <div className="parental-list">
        {found.map((g) => (
          <div key={g.key} className="parental-row">
            <Icon name="folder" size={16} />
            <div className="grow">
              <div>{g.name}</div>
              <div className="muted small">
                {g.count !== undefined ? `${g.count.toLocaleString()} · ` : ''}
                {g.sourceName ?? ''}
              </div>
            </div>
            <LockToggle kind="group" id={g.key} name={g.name} locked={false} onDone={onDone} />
          </div>
        ))}
        {!found.length && (
          <p className="muted small">
            {q ? `No ${KIND_NAMES[kind]} category matches “${q}”.` : 'Nothing else to lock here.'}
          </p>
        )}
      </div>
    </Group>
  )
}

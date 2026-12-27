// Settings → Profiles (admin: who uses this server, kids profiles) and Settings → Profile (your own name and
// password, and a backup file of your things).

import { useEffect, useRef, useState } from 'react'
import type { User } from '@broadcastr/core/types'
import { useApp, toast, bump, appStore } from '../../app/state'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { ApiError, get, post, patch, del } from '../../backend/http'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { player } from '../../player/controller'
import { errMsg } from '@broadcastr/core/lib/util'
import { canUseFiles } from '../../shell/shell'
import { DataSettings } from './DataPanel'
import { Row, Group, OnOff, TextInput } from './parts'
import { CloseX } from '../../ui/CloseX'

export function UsersPanel () {
  const v = useDataVersion('users')
  const [users] = useAsync(() => get<User[]>('/api/users'), [v], [] as User[])
  const me = useApp((s) => s.user)
  const [editing, setEditing] = useState<Partial<User> & { password?: string } | null>(null)
  return (
    <section className="card-section">
      <div className="section-head">
        <h2>Profiles</h2>
        <button
          title="Add a profile for someone else in the house. Each has its own favourites, history and reminders."
          className="btn"
          onClick={() => setEditing({ role: 'user' })}
        >
          <Icon name="plus" size={16} />
          Add profile
        </button>
      </div>
      <p className="muted">
        Everyone gets their own favourites, resume positions, history, reminders and settings. Sources, the
        library and recordings are shared. A profile without a password can be opened by anyone at home, and
        doesn't open at all away from home.
      </p>
      <div className="rec-list">
        {users.map((u) => (
          <div key={u.id} className="rec-item">
            <span className="avatar" style={{ background: u.color }}>{u.name.slice(0, 1).toUpperCase()}</span>
            <div className="rec-main">
              <div className="rec-title">{u.name}{u.id === me?.id ? <span className="muted"> (you)</span> : null}</div>
              <div className="muted small">
                {u.role === 'admin' ? 'Admin' : 'Viewer'}
                {u.kids
                  ? ` · kids profile${u.maxRating ? ` (up to ${['', 'G', 'PG', 'PG-13'][u.maxRating]})` : ''}`
                  : ''} · {u.hasPassword ? 'password set' : 'no password'}
                {u.lastSeen ? ` · last seen ${new Date(u.lastSeen).toLocaleDateString()}` : ''}
              </div>
            </div>
            <button
              title="Change this profile: its name, role, password, and limits for a kids profile"
              className="btn ghost"
              onClick={() => setEditing(u)}
            >
              Edit
            </button>
          </div>
        ))}
      </div>
      {editing && <UserDialog user={editing} self={editing.id === me?.id} onClose={() => setEditing(null)} />}
    </section>
  )
}

/**
 * Your own password is only changed or taken away with the one there is now, or a phone left lying about would be
 * enough to shut you out. Not on the server's own computer, which is where somebody goes who forgot it.
 */
function useCurrentPassword (hasPassword: boolean) {
  const local = useApp((s) => s.server?.local === true)
  const [value, setValue] = useState('')
  const [problem, setProblem] = useState('')
  // (the server has the last word on where this device is)
  const [asked, setAsked] = useState(false)
  return {
    needed: hasPassword && (asked || !local),
    value,
    problem,
    type: (v: string) => { setValue(v); setProblem('') },
    clear: () => { setValue(''); setProblem(''); setAsked(false) },
    /** Was it refused for that? Then it is said at the box, and nowhere else */
    refused: (e: unknown) => {
      if (!(e instanceof ApiError) || (e.code !== 'current_password' && e.status !== 429)) return false
      setAsked(true)
      setProblem(errMsg(e))
      return true
    },
  }
}

function CurrentPassword ({ c }: { c: ReturnType<typeof useCurrentPassword> }) {
  const admin = useApp((s) => s.user?.role === 'admin')
  const box = useRef<HTMLInputElement>(null)
  // (what has to be typed again is under the highlight)
  useEffect(() => { if (c.problem) { box.current?.focus(); box.current?.select() } }, [c.problem])
  return (
    <label>
      Current password
      <input
        ref={box}
        type="password"
        value={c.value}
        onChange={(e) => c.type(e.target.value)}
        autoComplete="current-password"
        aria-invalid={!!c.problem}
      />
      {c.problem && <span className="error-text small" role="alert">{c.problem}</span>}
      <small className="muted">
        Forgotten it? {admin ? 'Another admin' : 'An admin'} can give you a new one in Settings → Profiles. On the
        server's own computer you can change it here without the old one.
      </small>
    </label>
  )
}

/** Said while a password is short, not a rule: at home, on a child's profile, a short one does */
const ShortHint = ({ pw }: { pw: string }) => pw && pw.length < 8
  ? <small className="muted">At least 8 characters, if it is also used away from home.</small>
  : null

function UserDialog ({ user, self, onClose }: {
  user: Partial<User> & { password?: string }
  self: boolean
  onClose: () => void
}) {
  const [u, setU] = useState({ ...user, password: '' })
  const [clearPw, setClearPw] = useState(false)
  // (a second press while it is saved was told that there is a profile of that name already: the first one's)
  const [busy, setBusy] = useState(false)
  const current = useCurrentPassword(self && !!user.hasPassword)
  // (only for a password: a name or a limit is changed without)
  const asks = current.needed && (!!u.password || clearPw)
  const save = async () => {
    setBusy(true)
    try {
      const kids = { kids: !!u.kids, maxRating: u.kids ? u.maxRating ?? null : null, allowUnrated: !!u.allowUnrated }
      if (user.id) {
        await patch(`/api/users/${user.id}`, {
          name: u.name,
          role: u.role,
          ...kids,
          ...(u.password ? { password: u.password } : clearPw ? { password: null } : {}),
          ...(asks ? { current: current.value } : {}),
        })
      } else await post('/api/users', { name: u.name, role: u.role, ...kids, password: u.password || undefined })
      bump(['users'])
      onClose()
    } catch (e) { if (!asks || !current.refused(e)) toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>{user.id ? `Edit ${user.name}` : 'New profile'}</h2>
        <label>
          Name
          <input value={u.name ?? ''} onChange={(e) => setU({ ...u, name: e.target.value })} autoFocus />
        </label>
        <label>
          Role
          <select
            value={u.role}
            disabled={self}
            onChange={(e) =>
              setU({
                ...u,
                role: e.target.value as User['role'],
                ...(e.target.value === 'admin' ? { kids: false, maxRating: undefined } : {}),
              })}
          >
            <option value="user">Viewer: watches, records, sets reminders</option>
            <option value="admin">Admin: also manages sources, the library, profiles and the server</option>
          </select>
        </label>
        <OnOff
          label="Kids profile"
          checked={!!u.kids}
          disabled={u.role === 'admin'}
          onChange={(v) => setU({ ...u, kids: v, maxRating: v ? u.maxRating ?? 2 : undefined })}
        />
        {u.kids && (
          <div className="kids-opts">
            <label>Movies and shows rated up to
              <select
                value={u.maxRating ?? 0}
                onChange={(e) => setU({ ...u, maxRating: Number(e.target.value) || undefined })}
              >
                <option value={1}>All ages (G, TV-Y, TV-G)</option>
                <option value={2}>Kids (PG, TV-Y7, TV-PG)</option>
                <option value={3}>Teens (PG-13, TV-14)</option>
                <option value={0}>Any rating (only hide adult categories)</option>
              </select>
            </label>
            {!!u.maxRating && (
              <OnOff
                label="Also show titles without a rating"
                checked={!!u.allowUnrated}
                onChange={(v) => setU({ ...u, allowUnrated: v })}
              />
            )}
            {!!u.maxRating && !u.allowUnrated && (
              <p className="hint small">Movies and Series may be nearly empty at first: few titles have a rating yet.</p>
            )}
            <p className="muted small">
              Adult categories are always hidden. Ratings come from TMDB, Plex, Jellyfin or Emby; most IPTV
              movies and shows have none until someone opens them, so they stay hidden unless you allow
              unrated titles. To stop this profile switching to a grown-up one, set a parental PIN.
            </p>
          </div>
        )}
        <label>
          {user.hasPassword ? 'New password' : 'Password'}
          <input
            type="password"
            value={u.password}
            onChange={(e) => setU({ ...u, password: e.target.value })}
            placeholder={user.hasPassword ? 'Leave blank to keep it' : 'Optional'}
            autoComplete="new-password"
          />
          <ShortHint pw={u.password} />
        </label>
        {user.hasPassword && (
          <OnOff label="Remove the password" checked={clearPw} onChange={setClearPw} />
        )}
        {asks && <CurrentPassword c={current} />}
        <div className="row end">
          {user.id && !self && (
            <button
              className="btn danger"
              onClick={async () => {
                if (await ask(
                  `Remove ${user.name}? Their favourites, history and reminders are deleted.`,
                  'Remove the profile', 'danger'
                )) {
                  try {
                    await del(`/api/users/${user.id}`)
                    bump(['users'])
                    onClose()
                  } catch (e) {
                    toast(errMsg(e), 'error')
                  }
                }
              }}
            >
              Remove
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn"
            onClick={save}
            disabled={!u.name?.trim() || busy || (asks && !current.value)}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- my profile

async function savePassword (password: string, current?: string) {
  await patch('/api/me', { password, current })
  // (the part of a stream's address that says who is asking changes with it)
  const me = await get<{ user: User, streamToken: string }>('/api/me')
  appStore.set({ user: me.user, streamToken: me.streamToken })
}

export function ProfilePanel () {
  const user = useApp((s) => s.user)
  const server = useApp((s) => s.server)
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const current = useCurrentPassword(!!user?.hasPassword)
  if (!user) return null
  // (the page starts again: nothing of this profile stays behind for the next, least of all what is playing)
  const leave = async () => {
    await player.stop()
    await post('/api/logout')
    location.reload()
  }
  return (
    <>
      <Group title="You">
        <div className="row">
          <span className="avatar big" style={{ background: user.color }}>{user.name.slice(0, 1).toUpperCase()}</span>
          <div className="grow">
            <b>{user.name}</b>
            <div className="muted small">{user.role === 'admin' ? 'Admin' : 'Viewer'} on {location.host}</div>
          </div>
          {(server?.users.length ?? 0) > 1
            ? (
              <button title="Go back to the profile picker" className="btn ghost" onClick={leave}>
                Switch profile
              </button>
            )
            : null}
        </div>
        <Row label="Name">
          <TextInput
            value={user.name}
            onSave={async (name) => {
              if (!name) return false
              try {
                appStore.set({ user: await patch('/api/me', { name }) })
                return true
              } catch (e) {
                toast(errMsg(e), 'error')
                return false
              }
            }}
          />
        </Row>
        <Row
          label={user.hasPassword ? 'Change password' : 'Set a password'}
          hint={user.hasPassword ? 'Other devices using this profile have to sign in again with the new one.'
            : user.role === 'admin' ? 'Without one, your profile only opens on the server\'s own computer.'
            : 'Without one, anyone at home can open your profile, and it doesn\'t open away from home.'}
        >
          <form
            className="own-password"
            onSubmit={(e) => {
              e.preventDefault()
              if (!pw || busy || (current.needed && !current.value)) return
              setBusy(true)
              savePassword(pw, current.needed ? current.value : undefined).then(() => {
                setPw('')
                current.clear()
                toast('Password saved. Other devices using this profile have to sign in again.')
              }, (err) => { if (!current.refused(err)) toast(errMsg(err), 'error') }).then(() => setBusy(false))
            }}
          >
            {/* (which profile it is, for a password manager) */}
            <input type="text" name="username" value={user.name} autoComplete="username" readOnly hidden />
            {current.needed && <CurrentPassword c={current} />}
            <label>
              {user.hasPassword ? 'New password' : 'Password'}
              <input
                type="password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                autoComplete="new-password"
              />
              <ShortHint pw={pw} />
            </label>
            <button className="btn small" disabled={!pw || busy || (current.needed && !current.value)}>Save</button>
          </form>
        </Row>
        {/* (last, and asked about: it was the first thing the highlight came to, and one OK signed a TV out) */}
        <Row label="This device" hint="Your other devices stay signed in.">
          <button
            title="Sign this device out. Other devices stay signed in."
            className="btn ghost"
            onClick={async () => { if (await ask('Sign out on this device?', 'Sign out', 'danger')) await leave() }}
          >
            Sign out
          </button>
        </Row>
      </Group>
      {/* (a file that puts settings back is no toy) */}
      {canUseFiles && !user.kids && <DataSettings />}
    </>
  )
}

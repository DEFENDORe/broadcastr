// First run (create the admin profile) and the profile picker.

import { askPin } from '../ui/PinPrompt'
import { useEffect, useState } from 'react'
import { useApp, toast } from '../app/state'
import { post, get, ApiError } from '../backend/http'
import { backend } from '../backend'
import { Icon } from '../ui/Icon'
import { errMsg } from '@broadcastr/core/lib/util'
import { shell } from '../shell/shell'
import { OnYourPhone } from '../ui/OnYourPhone'

const finish = async () => {
  await backend.signedIn()
}

export function SetupScreen () {
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  // From another device the admin needs a password (the server refuses otherwise)
  const needPw = useApp((s) => s.server?.local === false)
  // Done on another device meanwhile (a phone, for someone at a TV): on to signing in
  useEffect(() => {
    const t = setInterval(() => {
      void get<{ setup: boolean }>('/api/status').then((s) => { if (!s.setup) location.reload() }, () => undefined)
    }, 4000)
    if (busy) clearInterval(t)
    return () => clearInterval(t)
  }, [busy])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await post('/api/setup', { name: name.trim() || 'Admin', password: pw || undefined })
      await finish()
    } catch (err) { toast(errMsg(err), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <Logo />
        <h1>Welcome to broadcastr</h1>
        <p className="muted">
          Let's set up this server. You'll be its admin: you add the IPTV sources, the media library and other
          people's profiles.
        </p>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex" autoFocus />
        </label>
        <label>
          Password <span className="muted small">
            {needPw
              ? '(needed: other devices can reach this server)'
              : '(optional here; needed to use this profile from other devices)'}
          </span>
          <input
            type="password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="new-password"
            required={needPw}
          />
        </label>
        <button className="btn big" disabled={busy || (needPw && !pw)}>Create my profile</button>
        <OnYourPhone title="Easier on your phone">Scan this to do it there. This screen follows by itself.</OnYourPhone>
      </form>
    </div>
  )
}

export function ProfilePicker () {
  const server = useApp((s) => s.server)
  const [picked, setPicked] = useState<string | null>(null)
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const users = server?.users ?? []
  const owner = server?.owner

  const login = async (id: string, password?: string) => {
    setBusy(true)
    try {
      try {
        await post('/api/login', { userId: id, password })
      } catch (err) {
        // a grown-up profile, with a parental PIN set: the PIN opens it
        if (!(err instanceof ApiError && err.code === 'pin_required')) throw err
        const name = users.find((u) => u.id === id)?.name ?? 'this'
        const ok = await askPin(
          `Open ${name}'s profile`,
          (pin) => post('/api/login', { userId: id, password, pin }),
          'Enter the parental PIN.'
        )
        if (!ok) return
      }
      await finish()
    } catch (err) {
      toast(errMsg(err), 'error')
      setPw('')
    } finally { setBusy(false) }
  }

  const choose = (u: typeof users[number]) => {
    if (u.hasPassword && !owner) { setPicked(u.id); setPw('') } else void login(u.id)
  }
  const user = users.find((u) => u.id === picked)

  return (
    <div className="signin">
      <div className="signin-card wide">
        <Logo />
        <h1>Who's watching?</h1>
        {!user && (
          <div className="profiles">
            {users.map((u) => (
              <button key={u.id} className="profile" onClick={() => choose(u)} disabled={busy} data-nav>
                <span className="avatar xl" style={{ background: u.color }}>{u.name.slice(0, 1).toUpperCase()}</span>
                <span>{u.name}</span>
                {u.hasPassword && !owner && <Icon name="hide" size={14} />}
              </button>
            ))}
          </div>
        )}
        {user && (
          <form className="pw-form" onSubmit={(e) => { e.preventDefault(); void login(user.id, pw) }}>
            <span className="avatar xl" style={{ background: user.color }}>{user.name.slice(0, 1).toUpperCase()}</span>
            <label>
              Password for {user.name}
              <input
                type="password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                autoFocus
                autoComplete="current-password"
              />
            </label>
            <div className="row center">
              {/* (a remote's Back and a controller's B press it: without that they offered to leave the app) */}
              <button type="button" className="btn ghost" data-nav-back onClick={() => setPicked(null)}>Back</button>
              <button className="btn" disabled={busy || !pw}>Sign in</button>
            </div>
          </form>
        )}
        {/* A TV app has no address bar: this is the way to another server from here */}
        {shell?.tv && !user && (
          <button
            className="btn ghost signin-server"
            title="Choose which broadcastr server this app uses"
            onClick={() => shell!.chooseServer()}
          >
            Use another server…
          </button>
        )}
      </div>
    </div>
  )
}

export function OfflineScreen () {
  const err = useApp((s) => s.bootError)
  return (
    <div className="signin">
      <div className="signin-card">
        <Logo />
        <h1>Can't reach the server</h1>
        <p className="muted">{err || 'The broadcastr server is not answering.'}</p>
        <button className="btn big" onClick={async () => {
          try { await get('/api/status'); location.reload() } catch { toast('Still not answering.', 'error') }
        }}>Try again</button>
        {shell && (
          <button
            title="Choose which broadcastr server this app uses"
            className="btn ghost"
            onClick={() => shell!.chooseServer()}
          >
            Choose another server…
          </button>
        )}
      </div>
    </div>
  )
}

function Logo () {
  return <div className="signin-logo"><Icon name="tv" size={40} /><span>broadcastr</span></div>
}


// First run (create the admin profile) and the profile picker.

import { askPin } from '../ui/PinPrompt'
import { useEffect, useRef, useState } from 'react'
import { useApp, toast } from '../app/state'
import { post, get, ApiError } from '../backend/http'
import { backend } from '../backend'
import { Icon } from '../ui/Icon'
import { errMsg } from '@broadcastr/core/lib/util'
import { shell } from '../shell/shell'
import { OnYourPhone } from '../ui/OnYourPhone'

/** Shorter than this is guessed soon, where anybody may try */
const SHORT = 8

const finish = async () => {
  await backend.signedIn()
}

export function SetupScreen () {
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  // From another device the admin needs a password (the server refuses otherwise)
  const needPw = useApp((s) => s.server?.local === false)
  const outside = useApp((s) => !!s.server?.outside)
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
      await post('/api/setup', { name: name.trim(), password: pw || undefined })
      await finish()
    } catch (err) { toast(errMsg(err), 'error') } finally { setBusy(false) }
  }
  // (whoever finds a new server on the internet first would be its admin: the server refuses)
  if (outside) {
    return (
      <div className="signin">
        <div className="signin-card">
          <Logo />
          <h1>Set this server up at home</h1>
          <p className="muted">
            This broadcastr server is new, and you are reaching it from outside its home network. Open it on a
            device at home to create the first profile; after that you can sign in from here.
          </p>
          <OtherName />
          {shell?.tv && <OtherServer />}
        </div>
      </div>
    )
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
          />
        </label>
        {pw.length > 0 && pw.length < SHORT && (
          <p className="muted small">At least {SHORT} characters, if you will also watch away from home.</p>
        )}
        <button className="btn big" disabled={busy || !name.trim() || (needPw && !pw)}>Create my profile</button>
        <OnYourPhone title="Easier on your phone">Scan this to do it there. This screen follows by itself.</OnYourPhone>
        {shell?.tv && <OtherServer />}
      </form>
    </div>
  )
}

export function ProfilePicker () {
  const server = useApp((s) => s.server)
  const [picked, setPicked] = useState<string | null>(null)
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState('')
  const box = useRef<HTMLInputElement>(null)
  const users = server?.users ?? []

  const login = async (id: string, password?: string) => {
    setBusy(true)
    setWrong('')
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
      // (said at the box: a note at the bottom is under a phone's keyboard)
      if (password === undefined) toast(errMsg(err), 'error')
      else { setWrong(errMsg(err)); box.current?.select() }
    } finally { setBusy(false) }
  }

  const choose = (u: typeof users[number]) => {
    if (u.hasPassword) { setPicked(u.id); setPw(''); setWrong('') } else void login(u.id)
  }
  const user = users.find((u) => u.id === picked)

  if (server?.byName) return <ByName />
  return (
    <div className="signin">
      <div className="signin-card wide">
        <Logo />
        <h1>Who's watching?</h1>
        {!user && (
          <div className="profiles">
            {users.map((u, i) => (
              <button
                key={u.id} className="profile" onClick={() => choose(u)} disabled={busy} data-nav
                data-nav-default={i === 0 || undefined}
              >
                <span className="avatar xl" style={{ background: u.color }}>{u.name.slice(0, 1).toUpperCase()}</span>
                <span>{u.name}</span>
                {u.hasPassword && (
                  <><Icon name="lock" size={14} /><span className="sr-only">needs a password</span></>
                )}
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
                ref={box}
                type="password"
                value={pw}
                onChange={(e) => { setPw(e.target.value); setWrong('') }}
                autoFocus
                autoComplete="current-password"
                aria-invalid={!!wrong}
              />
              {wrong && <span className="error-text small" role="alert">{wrong}</span>}
            </label>
            <div className="row center">
              {/* (a remote's Back and a controller's B press it: without that they offered to leave the app) */}
              <button type="button" className="btn ghost" data-nav-back onClick={() => setPicked(null)}>Back</button>
              <button className="btn" disabled={busy || !pw}>Sign in</button>
            </div>
          </form>
        )}
        {/* A TV app has no address bar: this is the way to another server from here */}
        {shell?.tv && !user && <OtherServer />}
      </div>
    </div>
  )
}

/**
 * Outside the home, in a browser nobody signed in from before: the profiles aren't shown to pick from (they
 * are nobody's business out there), so a name is typed with its password.
 */
function ByName () {
  const other = useApp((s) => s.server?.otherName)
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setWrong('')
    try {
      try {
        await post('/api/login', { name: name.trim(), password: pw })
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'pin_required')) throw err
        const ok = await askPin(
          `Open ${name.trim()}'s profile`,
          (pin) => post('/api/login', { name: name.trim(), password: pw, pin }),
          'Enter the parental PIN.'
        )
        if (!ok) return
      }
      await finish()
    } catch (err) { setWrong(errMsg(err)) } finally { setBusy(false) }
  }
  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <Logo />
        <h1>Sign in</h1>
        <p className="muted">
          {!other && "You're away from this server's home network. "}Type your profile's name and its password. (A profile
          without a password only opens at home.)
        </p>
        <OtherName />
        <label>
          Profile name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="username" />
        </label>
        <label>
          Password
          <input
            type="password" value={pw} onChange={(e) => { setPw(e.target.value); setWrong('') }}
            autoComplete="current-password" aria-invalid={!!wrong}
          />
          {wrong && <span className="error-text small" role="alert">{wrong}</span>}
        </label>
        <button className="btn big" disabled={busy || !name.trim() || !pw}>Sign in</button>
        {shell?.tv && <OtherServer />}
      </form>
    </div>
  )
}

/** For a device at home that only counts as outside for the name it asks by: how it would be let in as at home */
function OtherName () {
  const other = useApp((s) => s.server?.otherName)
  if (!other) return null
  const { address } = other
  return (
    <p className="notice warn">
      <span>
        You opened this by a name from the internet. At home use{' '}
        {address ? <a href={address}>{address}</a> : 'the server’s own address on your network'}, or have an admin
        enter the name in Settings → Remote access.
      </span>
    </p>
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
          <OtherServer />
        )}
      </div>
    </div>
  )
}

/** In a TV app, which has no address bar: the way to another server than the one it found */
const OtherServer = () => (
  <button
    type="button"
    className="btn ghost signin-server"
    title="Choose which broadcastr server this app uses"
    onClick={() => shell!.chooseServer()}
  >
    Use another server…
  </button>
)

function Logo () {
  return <div className="signin-logo"><Icon name="tv" size={40} /><span>broadcastr</span></div>
}


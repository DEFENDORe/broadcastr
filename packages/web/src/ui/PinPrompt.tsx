// The parental PIN prompt: a few digits, checked by the server. Used when something locked is
// played, when opening a grown-up profile, and when taking a lock off.

import { useEffect, useRef, useState } from 'react'
import { createStore, useStore } from '../lib/store'
import { post, ApiError } from '../backend/http'
import { errMsg } from '@broadcastr/core/lib/util'
import { Icon } from './Icon'
import { CloseX } from './CloseX'

interface Ask {
  title: string
  body?: string
  /** Called with the PIN; throws (wrong PIN) to keep the prompt open with the message */
  verify: (pin: string) => Promise<unknown>
  done: (ok: boolean) => void
}

const store = createStore<{ ask: Ask | null }>({ ask: null })

/** Shows the prompt; resolves true once `verify` accepts a PIN, false if cancelled */
export function askPin (title: string, verify: (pin: string) => Promise<unknown>, body?: string): Promise<boolean> {
  return new Promise((resolve) => {
    store.get().ask?.done(false)
    store.set({ ask: { title, body, verify, done: (ok) => { store.set({ ask: null }); resolve(ok) } } })
  })
}

/** True for the server's "this is locked, enter the PIN" answer */
const isLocked = (e: unknown) => e instanceof ApiError && e.status === 423

/** Runs `fn`; if it's refused because something is locked, asks for the PIN, unlocks and tries again */
export async function withUnlock<T> (fn: () => Promise<T>, what?: string): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!isLocked(e)) throw e
    const ok = await askPin(
      what ? `${what} is locked` : 'This is locked',
      (pin) => post('/api/parental/unlock', { pin }),
      'Enter the parental PIN to watch. It stays unlocked on this device for an hour.'
    )
    if (!ok) throw new ApiError('Locked: the PIN wasn\'t entered.', 423, 'locked')
    return fn()
  }
}

export function PinPrompt () {
  const ask = useStore(store, (s) => s.ask)
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setPin('')
    setErr('')
    setTimeout(() => input.current?.focus(), 30)
  }, [ask])
  if (!ask) return null
  const submit = async () => {
    if (pin.length < 4 || busy) return
    setBusy(true)
    try {
      await ask.verify(pin)
      ask.done(true)
    } catch (e) {
      setErr(errMsg(e))
      setPin('')
      input.current?.focus()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="dialog-backdrop pin-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) ask.done(false) }}
    >
      <form className="dialog pin-dialog" onSubmit={(e) => { e.preventDefault(); void submit() }} data-nav-scope>
        <CloseX onClose={() => ask.done(false)} />
        <div className="pin-ico"><Icon name="lock" size={26} /></div>
        <h2>{ask.title}</h2>
        {ask.body && <p className="muted">{ask.body}</p>}
        <input
          ref={input}
          className="pin-input"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          aria-label="Parental PIN"
          value={pin} placeholder="••••" onChange={(e) => { setPin(e.target.value.replace(/\D/g, '')); setErr('') }}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); ask.done(false) } }}
        />
        {err && <p className="error-text small">{err}</p>}
        <div className="row end">
          <button type="button" className="btn ghost" onClick={() => ask.done(false)}>Cancel</button>
          <button className="btn" disabled={pin.length < 4 || busy}>{busy ? 'Checking…' : 'OK'}</button>
        </div>
      </form>
    </div>
  )
}

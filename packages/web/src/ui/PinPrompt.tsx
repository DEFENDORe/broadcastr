// The parental PIN prompt: a few digits, checked by the server. Used when something locked is
// played, when opening a grown-up profile, and when taking a lock off.

import { useEffect, useRef, useState } from 'react'
import { createStore, useStore } from '../lib/store'
import { post, ApiError } from '../backend/http'
import { errMsg } from '@broadcastr/core/lib/util'
import { Icon } from './Icon'
import { CloseX } from './CloseX'
import { padMode } from '../input/mode'
import { openKeyboard } from '../input/keyboard'

interface Ask {
  title: string
  body?: string
  /** Called with the PIN; throws (wrong PIN) to keep the prompt open with the message */
  verify: (pin: string) => Promise<unknown>
  done: (ok: boolean) => void
}

const store = createStore<{ ask: Ask | null }>({ ask: null })

/** Somebody is being asked for the PIN right now */
export const pinAsked = () => !!store.get().ask

/** Shows the prompt; resolves true once `verify` accepts a PIN, false if cancelled, or no longer wanted (`signal`) */
export function askPin (
  title: string, verify: (pin: string) => Promise<unknown>, body?: string, signal?: AbortSignal
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return }
    store.get().ask?.done(false)
    const ask: Ask = {
      title,
      body,
      verify,
      done: (ok) => {
        signal?.removeEventListener('abort', gone)
        // (another prompt may have taken its place by the time a PIN has been checked)
        if (store.get().ask === ask) store.set({ ask: null })
        resolve(ok)
      },
    }
    const gone = () => ask.done(false)
    signal?.addEventListener('abort', gone)
    store.set({ ask })
  })
}

/** True for the server's "this is locked, enter the PIN" answer */
const isLocked = (e: unknown) => e instanceof ApiError && e.status === 423

/**
 * Runs `fn`; if it's refused because something is locked, asks for the PIN, unlocks and tries again. `signal`:
 * something else was picked meanwhile. The prompt goes then, or it lay over the next channel and had its keys.
 */
export async function withUnlock<T> (fn: () => Promise<T>, what?: string, signal?: AbortSignal): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!isLocked(e)) throw e
    const ok = await askPin(
      what ? `${what} is locked` : 'This is locked',
      (pin) => post('/api/parental/unlock', { pin }),
      'Enter the parental PIN to watch. It stays unlocked on this device for an hour.',
      signal
    )
    if (!ok || signal?.aborted) throw new ApiError('Locked: the PIN wasn\'t entered.', 423, 'locked')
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
    // (with a controller or a remote there is only one thing to do with it: the digits are there at once)
    setTimeout(() => { input.current?.focus(); if (input.current && padMode()) openKeyboard(input.current) }, 30)
  }, [ask])
  if (!ask) return null
  const submit = async () => {
    if (pin.length < 4 || busy) return
    setBusy(true)
    try {
      await ask.verify(pin)
      ask.done(true)
    } catch (e) {
      if (store.get().ask !== ask) return
      setErr(errMsg(e))
      setPin('')
      input.current?.focus()
      // (once the box has been emptied, and says what was wrong with the last one)
      if (padMode()) setTimeout(() => { if (input.current) openKeyboard(input.current) }, 30)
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
          aria-label={err || 'Parental PIN'}
          value={pin} placeholder="PIN" onChange={(e) => { setPin(e.target.value.replace(/\D/g, '')); setErr('') }}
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

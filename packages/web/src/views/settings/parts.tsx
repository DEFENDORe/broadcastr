// Building blocks every settings panel uses: a labelled row, a titled group, a switch (by itself, or with its
// words in a form or a dialog), boxes for a text and a number, a choice that opens a dialog, and the folder picker.

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { toast } from '../../app/state'
import { useAsync } from '../../lib/hooks'
import { get } from '../../backend/http'
import { Icon } from '../../ui/Icon'
import { errMsg } from '@broadcastr/core/lib/util'
import { CloseX } from '../../ui/CloseX'

/** Who a setting is for: whoever is signed in, the device in hand, or everybody who uses this server */
export type Scope = 'you' | 'device' | 'all'
/** The id of a row's name: what a box in it is called, for a screen reader */
const RowName = createContext<string | undefined>(undefined)

/** `scope`: for a row that is for somebody else than the rows around it */
export function Row ({ label, hint, children, scope }: {
  label: string
  hint?: ReactNode
  children: ReactNode
  scope?: Scope
}) {
  const id = useId()
  return (
    <div className="set-row" role="group" aria-labelledby={id}>
      <div className="set-label">
        <b><span id={id}>{label}</span>{scope && <ScopeTag scope={scope} />}</b>{hint && <small>{hint}</small>}
      </div>
      <div className="set-ctl"><RowName.Provider value={id}>{children}</RowName.Provider></div>
    </div>
  )
}
const SCOPES: Record<Scope, [icon: string, text: string, tip: string]> = {
  you: ['user', 'Your profile', 'For your profile: it follows you to every device you sign in on'],
  device: ['desktop', 'This device', 'Kept on this device: your other devices have their own'],
  all: ['users', 'Everybody', 'For everybody who uses this server'],
}
export function ScopeTag ({ scope }: { scope: Scope }) {
  const [icon, text, tip] = SCOPES[scope]
  return <span className="scope" title={tip}><Icon name={icon} size={13} />{text}</span>
}
/** `scope`: on a page that mixes them, who this group's settings are for */
export function Group ({ title, children, right, scope }: {
  title: string
  children: ReactNode
  right?: ReactNode
  scope?: Scope
}) {
  return (
    <section className="card-section set-group">
      <div className="section-head"><h3>{title}{scope && <ScopeTag scope={scope} />}</h3>{right}</div>
      {children}
    </section>
  )
}
export function Toggle ({ checked, onChange, label, disabled, title }: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
  title?: string
}) {
  return (
    <label className="switch" title={title}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
      />
      <span className="switch-track" />
    </label>
  )
}
/** A yes or no in a form, a dialog or a list: what it is, and its switch at the end of the line */
export function OnOff ({ label, hint, checked, onChange, disabled, title }: {
  label: string
  hint?: ReactNode
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  title?: string
}) {
  return (
    <div className={'opt' + (disabled ? ' off' : '')} title={title}>
      <span className="opt-text">{label}{hint && <small>{hint}</small>}</span>
      <Toggle label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  )
}
/** Looks like a drop-down and opens a dialog: for a choice that takes more than a few words in a list */
export function Pick ({ children, title, none, onClick }: {
  children: ReactNode
  title?: string
  /** Nothing is chosen: said in grey */
  none?: boolean
  onClick: () => void
}) {
  return (
    <button className={'pick' + (none ? ' none' : '')} title={title} onClick={onClick}>
      <span>{children}</span><Icon name="down" size={15} />
    </button>
  )
}
/**
 * A text that is saved as a whole: on Enter, on Done of the on-screen keyboard, or on leaving the box. (Saved with
 * every letter, half a word was put to use, and the answer to one letter took away the next.) `onSave` says false
 * when it came to nothing: the box then shows what is really set.
 */
function useTyped (value: string, onSave: (v: string) => unknown) {
  const [v, setV] = useState(value)
  const box = useRef<HTMLInputElement>(null)
  /** Asked for, and not heard back as the value yet: leaving the box after Enter is not another wish */
  const sent = useRef<string | null>(null)
  const gone = useRef(false)
  useEffect(() => { sent.current = null; setV(value) }, [value])
  const send = (text: string) => {
    if (text === (sent.current ?? value)) { if (sent.current === null && !gone.current) setV(value); return }
    sent.current = text
    void Promise.resolve(onSave(text)).then((ok) => {
      if (ok !== false || sent.current !== text) return
      sent.current = null
      if (!gone.current) setV(value)
    })
  }
  const save = () => send((box.current?.value ?? v).trim())
  const latest = useRef(save)
  latest.current = save
  useEffect(() => {
    // (Done says so with a change that no browser made: input/keyboard.ts)
    const done = (e: Event) => { if (!e.isTrusted) latest.current() }
    const el = box.current
    el?.addEventListener('change', done)
    gone.current = false
    return () => {
      el?.removeEventListener('change', done)
      // (the page was left with the box still in use, by Back: a box that is taken away isn't told that it was left)
      gone.current = true
      latest.current()
    }
  }, [])
  const props = {
    ref: box,
    value: v,
    onChange: (e: { target: HTMLInputElement }) => setV(e.target.value),
    onBlur: () => save(),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' && e.nativeEvent.isTrusted) save() },
    spellCheck: false,
    autoComplete: 'off',
  }
  return { v, setV, send, props }
}
export function TextInput ({ value, onSave, placeholder, label, inputMode, clean }: {
  value: string
  onSave: (v: string) => unknown
  placeholder?: string
  /** What a screen reader calls it, where no row does */
  label?: string
  inputMode?: 'url' | 'numeric'
  /** Leaves out what doesn't belong in it, while it is typed */
  clean?: (v: string) => string
}) {
  const { setV, props } = useTyped(value, onSave)
  const row = useContext(RowName)
  return (
    <input
      {...props}
      onChange={(e) => setV(clean ? clean(e.target.value) : e.target.value)}
      placeholder={placeholder}
      inputMode={inputMode}
      autoCapitalize={inputMode === 'url' ? 'none' : undefined}
      aria-label={label}
      aria-labelledby={label ? undefined : row}
    />
  )
}
export function NumInput ({ value, min, max, step = 1, onChange, suffix }: {
  value: number
  min: number
  max: number
  step?: number
  /** (it may say false: it came to nothing, and the box shows what is really set) */
  onChange: (v: number) => unknown
  suffix?: string
}) {
  const [v, setV] = useState(String(value))
  const row = useContext(RowName)
  useEffect(() => setV(String(value)), [value])
  /** Sent, and not heard back as the value yet */
  const asked = useRef(false)
  useEffect(() => { asked.current = false }, [value])
  // (a page left by Back takes the box away without telling it that it was left)
  const leave = useRef(() => {})
  leave.current = () => {
    const n = Number(v)
    if (v !== '' && n >= min && n <= max && n !== value && !asked.current) onChange(n)
  }
  useEffect(() => () => leave.current(), [])
  return (
    <span className="num-input">
      <input
        type="number" value={v} min={min} max={max} step={step} aria-labelledby={row}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          const n = Number(v)
          if (v !== '' && n >= min && n <= max) {
            setV(String(n === value ? value : n))
            if (n !== value) {
              asked.current = true
              void Promise.resolve(onChange(n)).then((ok) => {
                if (ok === false) { asked.current = false; setV(String(value)) }
              })
            }
            return
          }
          setV(String(value))
          toast(`This has to be between ${min} and ${max}.`, 'error')
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      {suffix && <small>{suffix}</small>}
    </span>
  )
}

export function FolderInput ({ value, placeholder, onChange }: {
  value: string
  placeholder?: string
  onChange: (v: string) => unknown
}) {
  const { v, setV, send, props } = useTyped(value, onChange)
  const [browse, setBrowse] = useState(false)
  const row = useContext(RowName)
  return (
    <span className="row nowrap">
      <input {...props} placeholder={placeholder} aria-labelledby={row} />
      <button
        title="Pick a folder on the server's computer"
        className="btn ghost small"
        onClick={() => setBrowse(true)}
      >
        Browse…
      </button>
      {browse && (
        <FolderPicker
          // (a placeholder may be the folder used without one, or a word such as "None")
          start={v || (placeholder && /[\\/]/.test(placeholder) ? placeholder : undefined)}
          onPick={(p) => {
            setBrowse(false)
            setV(p)
            send(p)
          }}
          onClose={() => setBrowse(false)}
        />
      )}
    </span>
  )
}

export function FolderPicker ({ start, onPick, onClose }: {
  start?: string
  onPick: (path: string) => void
  onClose: () => void
}) {
  const [path, setPath] = useState<string | undefined>(start)
  const [data, loading] = useAsync(
    () => get<{ path: string, parent?: string, dirs: string[] }>(
      `/api/fs${path ? '?path=' + encodeURIComponent(path) : ''}`
    ).catch((e) => { toast(errMsg(e), 'error'); return null }),
    [path],
    null as { path: string, parent?: string, dirs: string[] } | null
  )
  const join = (a: string, b: string) =>
    a.replace(/[\\/]+$/, '') + (a.includes('\\') && !a.includes('/') ? '\\' : '/') + b
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog folder-picker" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>Choose a folder on the server</h2>
        <div className="fp-path"><code>{data?.path ?? path}</code></div>
        <div className="fp-list">
          {loading && <div className="spinner inline" />}
          {data?.parent && (
            <button data-nav onClick={() => setPath(data.parent)}><Icon name="up" size={16} /> ..</button>
          )}
          {data?.dirs.map((d) => (
            <button key={d} data-nav onClick={() => setPath(join(data.path, d))}>
              <Icon name="folder" size={16} /> {d}
            </button>
          ))}
          {data && !data.dirs.length && <p className="muted small">No folders inside.</p>}
        </div>
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            title="Use the folder shown above"
            className="btn"
            disabled={!data}
            onClick={() => data && onPick(data.path)}
          >
            Use this folder
          </button>
        </div>
      </div>
    </div>
  )
}

export const hostName = (u?: string) => {
  try { return u ? new URL(/^https?:/i.test(u) ? u : 'http://' + u).hostname : '' } catch { return '' }
}

export const fmtSecs = (ms: number) => ms < 10_000 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms / 1000) + ' s'

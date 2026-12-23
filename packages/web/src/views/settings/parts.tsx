// Building blocks every settings panel uses: a labelled row, a titled group, a switch (by itself, or with its
// words in a form or a dialog), a number box, a choice that opens a dialog, and the folder picker.

import { useEffect, useState, type ReactNode } from 'react'
import { toast } from '../../app/state'
import { useAsync } from '../../lib/hooks'
import { get } from '../../backend/http'
import { Icon } from '../../ui/Icon'
import { errMsg } from '@broadcastr/core/lib/util'
import { CloseX } from '../../ui/CloseX'

/** Who a setting is for: whoever is signed in, the device in hand, or everybody who uses this server */
export type Scope = 'you' | 'device' | 'all'
/** `scope`: for a row that is for somebody else than the rows around it */
export function Row ({ label, hint, children, scope }: {
  label: string
  hint?: ReactNode
  children: ReactNode
  scope?: Scope
}) {
  return (
    <div className="set-row">
      <div className="set-label">
        <b>{label}{scope && <ScopeTag scope={scope} />}</b>{hint && <small>{hint}</small>}
      </div>
      <div className="set-ctl">{children}</div>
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
export function NumInput ({ value, min, max, step = 1, onChange, suffix }: {
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  suffix?: string
}) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  return (
    <span className="num-input">
      <input type="number" value={v} min={min} max={max} step={step} onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          const n = Number(v)
          if (n >= min && n <= max && n !== value) onChange(n); else setV(String(value))
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      {suffix && <small>{suffix}</small>}
    </span>
  )
}

export function FolderInput ({ value, placeholder, onChange }: {
  value: string
  placeholder?: string
  onChange: (v: string) => void
}) {
  const [v, setV] = useState(value)
  const [browse, setBrowse] = useState(false)
  useEffect(() => setV(value), [value])
  return (
    <span className="row nowrap">
      <input
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => { if (v !== value) onChange(v) }}
        spellCheck={false}
      />
      <button
        title="Pick a folder on the server's computer"
        className="btn ghost small"
        onClick={() => setBrowse(true)}
      >
        Browse…
      </button>
      {browse && (
        <FolderPicker
          start={v || placeholder}
          onPick={(p) => {
            setBrowse(false)
            setV(p)
            onChange(p)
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

// Records a channel from one time to another, whatever is on: for a channel without a guide, or one whose guide is
// wrong. Everything but the names is chosen from lists, so a remote's arrows will do.

import { useState } from 'react'
import type { Channel } from '@broadcastr/core/types'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { backend } from '../../backend'
import { bookRecording, whenAt } from '../../app/clashes'
import { closeDialog } from '../../app/nav'
import { toast } from '../../app/state'
import { useNow } from '../../lib/hooks'
import { CloseX } from '../../ui/CloseX'
import { PickChannel } from './PickChannel'

const MINUTE = 60_000
/** How far ahead (days) */
const DAYS = 14
/** Minutes */
const LENGTHS = [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 720]

const lengthName = (min: number) =>
  min < 60 ? `${min} minutes` : `${min / 60} hour${min === 60 ? '' : 's'}`.replace('.5', '½')
const hourName = (h: number) => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' })
const dayName = (day: Date, i: number) => i === 0 ? 'Today' : i === 1 ? 'Tomorrow'
  : day.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })

export function ByTimeDialog ({ channel }: { channel?: Channel }) {
  const now = useNow(10_000)
  const [ch, setCh] = useState(channel)
  // The next half hour, unless somebody says otherwise. (The days are counted from the one it was opened on.)
  const [first] = useState(() => new Date(Math.ceil(Date.now() / (30 * MINUTE)) * 30 * MINUTE))
  const [today] = useState(() => new Date())
  const [day, setDay] = useState(first.getDate() === today.getDate() ? 0 : 1)
  const [hour, setHour] = useState(first.getHours())
  const [minute, setMinute] = useState(first.getMinutes())
  const [length, setLength] = useState(60)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const dateOf = (i: number, h = 0, m = 0) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, h, m)
  const chosen = dateOf(day, hour, minute).getTime()
  const stop = chosen + length * MINUTE
  const over = stop <= now
  const begun = chosen < now && !over

  const save = async () => {
    if (!ch || over || busy) return
    setBusy(true)
    // (begun already: from this moment on, and what was before isn't missing)
    const p = { start: Math.max(chosen, Date.now()), stop, title: name.trim() || ch.name }
    let set = false
    await bookRecording(ch.id, p, async () => { await backend.recordByTime(ch, p); set = true })
      .catch((e) => toast(errMsg(e), 'error'))
    setBusy(false)
    if (!set) return
    toast(begun ? `Recording ${p.title} until ${fmtTime(stop)}.` : `Will record ${p.title} ${whenAt(p.start)}.`)
    closeDialog()
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog" data-nav-scope data-nav-lines>
        <CloseX onClose={closeDialog} />
        <h2>Record by time</h2>
        <p className="muted small">From one time to another, whatever is on. It works without a guide, too.</p>
        <PickChannel name={ch?.name} onPick={setCh} />
        <div className="two">
          <label>
            Day
            <select value={day} onChange={(e) => setDay(Number(e.target.value))}>
              {Array.from({ length: DAYS }, (_, i) => <option key={i} value={i}>{dayName(dateOf(i), i)}</option>)}
            </select>
          </label>
          <label>
            For
            <select value={length} onChange={(e) => setLength(Number(e.target.value))}>
              {LENGTHS.map((n) => <option key={n} value={n}>{lengthName(n)}</option>)}
            </select>
          </label>
          <label>
            From, hour
            <select value={hour} onChange={(e) => setHour(Number(e.target.value))}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourName(h)}</option>)}
            </select>
          </label>
          <label>
            Minutes
            <select value={minute} onChange={(e) => setMinute(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) =>
                <option key={i} value={i * 5}>{String(i * 5).padStart(2, '0')}</option>)}
            </select>
          </label>
        </div>
        <label>
          Name
          <input
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            placeholder={ch?.name ?? 'The channel’s, if you give none'}
          />
        </label>
        <p className={over ? 'error-text small' : 'muted small'} role="status">
          {over ? 'That time has passed.'
            : `${begun ? 'From now' : `From ${fmtTime(chosen)}`} until ${fmtTime(stop)}.`}
        </p>
        <div className="row end">
          <button className="btn ghost" onClick={closeDialog}>Cancel</button>
          <button className="btn" onClick={() => void save()} disabled={!ch || over || busy}>Record</button>
        </div>
      </div>
    </div>
  )
}

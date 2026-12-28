// Recordings → Series: the rules that record every new episode of something, and the dialog that makes one.

import { useState } from 'react'
import type { SeriesRule } from '@broadcastr/core/types'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { bump, toast } from '../../app/state'
import { saveSeriesRule } from '../../app/clashes'
import { del, get, post } from '../../backend/http'
import { CloseX } from '../../ui/CloseX'
import { Failed } from '../../ui/Failed'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { OnOff } from '../settings/parts'
import { PickChannel } from './PickChannel'
import { useMine } from './whose'

export function SeriesRules () {
  const mine = useMine()
  const v = useDataVersion('rules', 'schedules')
  const [got, , failed] = useAsync(
    () => get<SeriesRule[]>('/api/rules'), [v], undefined as SeriesRule[] | undefined
  )
  const rules = got ?? []
  const [editing, setEditing] = useState<Partial<SeriesRule> | null>(null)
  return (
    <>
      <p className="muted">
        Series rules record every airing of a programme by title, now and in future guide updates. Episodes
        already recorded are skipped, and you can keep only the newest few.
      </p>
      <div className="row">
        <button
          title="Record every airing of a programme, by its title"
          className="btn"
          onClick={() => setEditing({ newOnly: true, keep: 0, enabled: true })}
        >
          <Icon name="plus" size={16} />
          New rule
        </button>
      </div>
      {failed && !got && <Failed failed={failed} what="The series rules" />}
      {!rules.length && got && (
        <div className="empty-card">
          <Icon name="series" size={36} />
          <p>No series rules. In the guide, open a programme and pick <b>Record series</b>, or add one here.</p>
        </div>
      )}
      <div className="rec-list">
        {rules.map((r) => (
          <div key={r.id} className={'rec-item' + (r.enabled ? '' : ' disabled')}>
            <div className="rec-main">
              <div className="rec-title">{r.title}</div>
              <div className="muted small">
                {r.channelName
                  ? `On ${r.channelName}`
                  : 'Any channel'} · {r.newOnly
                    ? 'new episodes only'
                    : 'new and repeats'} · {r.keep
                      ? `keep newest ${r.keep}`
                      : 'keep all'}{r.around
                        ? ` · around ${clockAt(r.around.at)}` : ''} · {r.padBefore} min before, {r.padAfter} min after
              </div>
            </div>
            {mine(r) && (
              <>
                <button
                  title="Change the channel, the time of day, whether repeats are skipped, how many are kept, and the extra time"
                  className="btn ghost"
                  onClick={() => setEditing(r)}
                >
                  Edit
                </button>
                <button
                  className="ib"
                  onClick={async () => {
                    if (await ask(
                      `Stop recording "${r.title}"? Upcoming recordings from this rule are cancelled; finished ones are kept.`,
                      'Stop recording it', 'danger'
                    )) {
                      try { await del(`/api/rules/${r.id}`) } catch (e) { toast(errMsg(e), 'error') }
                      bump(['rules', 'schedules'])
                    }
                  }}
                  aria-label="Delete rule"
                  title="Stop recording this series. Recordings already made are kept."
                >
                  <Icon name="trash" />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {editing && <RuleDialog rule={editing} onClose={() => setEditing(null)} />}
    </>
  )
}

/** Half hours of a day, as minutes after midnight */
const TIMES = Array.from({ length: 48 }, (_, i) => i * 30)
const clockAt = (at: number) => fmtTime(new Date(2026, 0, 1, Math.floor(at / 60), at % 60).getTime())
const MINUTES = [0, 1, 2, 5, 10, 15, 20, 30]

/** Extra minutes. Nothing chosen: what the server's settings have for every recording. */
function Minutes ({ value, onChange }: { value?: number, onChange: (v: number | undefined) => void }) {
  const list = value === undefined || MINUTES.includes(value) ? MINUTES : [...MINUTES, value].sort((a, b) => a - b)
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}>
      <option value="">As usual</option>
      {list.map((n) => <option key={n} value={n}>{n ? `${n} min` : 'None'}</option>)}
    </select>
  )
}

function RuleDialog ({ rule, onClose }: { rule: Partial<SeriesRule>, onClose: () => void }) {
  const [r, setR] = useState(rule)
  const { timeZone: zone } = Intl.DateTimeFormat().resolvedOptions()
  const up = (p: Partial<SeriesRule>) => setR((x) => ({ ...x, ...p }))
  const [preview] = useAsync(
    async () =>
      (r.title && r.title.trim().length >= 2
        ? post<{ title: string, start: number, stop: number, channelName: string, sub?: string, ep?: string }[]>(
          '/api/rules/preview',
          { title: r.title, channelId: r.channelId, newOnly: r.newOnly, around: r.around }
        )
        : []),
    [r.title, r.channelId, r.newOnly, r.around?.at],
    []
  )
  // (a second press while it is saved would make the same rule again)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      toast('Series rule saved.' + await saveSeriesRule(r))
      onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>{rule.id ? 'Edit series rule' : 'New series rule'}</h2>
        <label>
          Programme title
          <input
            value={r.title ?? ''}
            onChange={(e) => up({ title: e.target.value })}
            placeholder="Exactly as the guide shows it"
            autoFocus
          />
        </label>
        <PickChannel
          name={r.channelId && r.channelName}
          onPick={(c) => up({ channelId: c?.id, channelName: c?.name })}
          any
        />
        <OnOff
          label="Skip repeats"
          hint="When the guide marks them. Guides that don't have everything recorded."
          checked={!!r.newOnly}
          onChange={(newOnly) => up({ newOnly })}
        />
        <div className="two">
          <label title="When there are more recordings of this series than this, the oldest are deleted">
            Keep
            <select value={String(r.keep ?? 0)} onChange={(e) => up({ keep: Number(e.target.value) })}>
              <option value="0">All recordings</option>
              {[1, 2, 3, 5, 10, 20].map((n) => <option key={n} value={n}>Newest {n}</option>)}
            </select></label>
          <label title="Only showings that begin within an hour of this time">
            Time of day
            <select
              value={r.around?.at ?? ''}
              onChange={(e) => up({ around: e.target.value ? { at: Number(e.target.value), zone } : undefined })}
            >
              <option value="">Any time</option>
              {TIMES.map((at) => <option key={at} value={at}>Around {clockAt(at)}</option>)}
            </select>
          </label>
          <label title="Start early, in case the programme does">
            Extra time before
            <Minutes value={r.padBefore} onChange={(padBefore) => up({ padBefore })} />
          </label>
          <label title="Finish late, in case the programme does">
            Extra time after
            <Minutes value={r.padAfter} onChange={(padAfter) => up({ padAfter })} />
          </label>
        </div>
        {rule.id && (
          <OnOff
            label="On"
            hint="Off: the rule is kept, and records nothing"
            checked={r.enabled !== false}
            onChange={(enabled) => up({ enabled })}
          />
        )}
        <h3>Coming up ({preview.length})</h3>
        <div className="rule-preview">
          {!preview.length && (
            <p className="muted small">Nothing in the guide matches yet. The rule keeps looking as guides update.</p>
          )}
          {preview.slice(0, 12).map((p, i) => (
            <div key={i} className="small">
              {new Date(p.start).toLocaleString([], {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })} · {p.channelName}
              {p.ep || p.sub ? ` · ${p.ep ?? p.sub}` : ''}
            </div>
          ))}
        </div>
        <div className="row end">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={!r.title?.trim() || busy}>Save</button>
        </div>
      </div>
    </div>
  )
}

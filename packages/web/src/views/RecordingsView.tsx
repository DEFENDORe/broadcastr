// Recordings: what is recorded, what is coming up, and the series being recorded.

import { useEffect, useState } from 'react'
import { useAsync, useDataVersion, useNow } from '../lib/hooks'
import type { Recording, Schedule, SeriesRule, Channel } from '@broadcastr/core/types'
import { player } from '../player/controller'
import { usePlayer, watching } from '../player/state'
import { Icon } from '../ui/Icon'
import { ask } from '../ui/ask'
import { toast, bump, appStore } from '../app/state'
import { saveSeriesRule } from '../app/clashes'
import { recordingsTab, useRecordingsTab } from '../app/nav'
import { useShoulders } from '../input/gamepad'
import { isCouch } from '../input/couch'
import { canUseFiles } from '../shell/shell'
import { Upcoming } from './recordings/RemindersView'
import { fmtBytes, fmtDuration, fmtTime, errMsg } from '@broadcastr/core/lib/util'
import { backend } from '../backend'
import { get, post, del } from '../backend/http'
import { CloseX } from '../ui/CloseX'

type Rec = Recording & { active?: boolean, size?: number }
const NO_RECS: Rec[] = []

async function download (rec: Recording) {
  try {
    const url = backend.recordingUrl(rec)
    const a = document.createElement('a')
    a.href = `${url}&st=${appStore.get().streamToken}`
    a.download =
      `${rec.title.replace(/[^\w\- ().]+/g, '_').slice(0, 80)} ${new Date(rec.started).toISOString().slice(0, 16).replace(/[T:]/g, '-')}.ts`
    document.body.appendChild(a)
    a.click()
    a.remove()
  } catch (e) {
    toast('Download failed: ' + errMsg(e), 'error')
  }
}

async function remove (rec: Recording) {
  if (!await ask(`Delete "${rec.title}"? This cannot be undone.`, 'Delete it')) return
  try { await backend.deleteRecording(rec.id) } catch (e) { toast(errMsg(e), 'error') }
}

export function RecordingsView () {
  const tab = useRecordingsTab()
  // A controller's LB / RB step through the tabs
  useShoulders((by) => {
    const tabs = ['recorded', 'upcoming', 'series'] as const
    const next = tabs[tabs.indexOf(tab) + by]
    if (next) recordingsTab.set(next)
  })
  const schedVersion = useDataVersion('schedules')
  const [waiting] = useAsync(
    async () => (await backend.schedules()).filter((s) => s.status === 'pending' || s.status === 'active').length,
    [schedVersion],
    0
  )
  return (
    <div className="page rec-page">
      <div className="section-head">
        <h1>Recordings</h1>
        <div className="seg" role="tablist" aria-label="Recordings">
          <button
            title="Finished recordings, and any in progress"
            role="tab"
            aria-selected={tab === 'recorded'}
            className={tab === 'recorded' ? 'on' : ''}
            onClick={() => recordingsTab.set('recorded')}
          >
            Recorded
          </button>
          <button
            title="Recordings and reminders that are set, and what has just finished"
            role="tab"
            aria-selected={tab === 'upcoming'}
            className={tab === 'upcoming' ? 'on' : ''}
            onClick={() => recordingsTab.set('upcoming')}
          >
            Coming up
            {waiting > 0 && <span className="count-pill">{waiting}</span>}
          </button>
          <button
            title="Rules that record every new episode of a programme"
            role="tab"
            aria-selected={tab === 'series'}
            className={tab === 'series' ? 'on' : ''}
            onClick={() => recordingsTab.set('series')}
          >
            Series
          </button>
        </div>
      </div>
      {tab === 'recorded' ? <RecordingList /> : tab === 'upcoming' ? <Upcoming /> : <SeriesRules />}
    </div>
  )
}

function RecordingList () {
  const version = useDataVersion('recordings')
  const now = useNow(5000)
  const active = usePlayer((s) => s.recording?.id)
  const playingId = usePlayer((s) => {
    const on = watching(s)
    return on?.kind === 'recording' ? on.recording.id : undefined
  })
  // While something is being recorded its size and length grow: refresh every few seconds. Otherwise
  // the list only changes when the server says so.
  const [growing, setGrowing] = useState(false)
  const [got, asking] = useAsync(
    () => backend.recordings() as Promise<Rec[]>,
    [version, active, growing ? Math.floor(now / 5000) : 0],
    undefined as Rec[] | undefined
  )
  const recs = got ?? NO_RECS
  useEffect(() => { setGrowing(recs.some((r) => r.active)) }, [recs])
  const schedVersion = useDataVersion('schedules')
  const [scheduled] = useAsync(
    async () => (await backend.schedules()).filter((s) => s.status === 'pending' || s.status === 'active'),
    [schedVersion],
    [] as Schedule[]
  )

  return (
    <>
      <p className="muted">
        {<>
          Recordings are made and kept by your broadcastr server, so they're on every device you use and keep
          going with the app closed. A channel someone is watching is recorded over the same provider connection.
        </>}
      </p>
      {scheduled.length > 0 && (
        <div className="row sched-link">
          <Icon name="bell" size={16} />
          <span>
            {scheduled.length === 1
              ? '1 programme is scheduled'
              : `${scheduled.length} programmes are scheduled`} to record or remind you.
          </span>
          <button className="link-btn" onClick={() => recordingsTab.set('upcoming')}>See what's coming up</button>
        </div>
      )}
      {!recs.length && (got || !asking) && (
        <div className="empty-card">
          <Icon name="record" size={36} />
          <p>
            No recordings yet. While watching a live channel, press the record button, or pick Record on a
            programme in the guide.
          </p>
        </div>
      )}
      <div className="rec-list">
        {recs.map((r) => {
          const isActive = !!r.active
          const dur = r.duration ?? ((r.ended ?? Date.now()) - r.started) / 1000
          const bytes = r.size ?? r.bytes
          const canStop = isActive
          return (
            <div key={r.id} className="rec-item">
              <div className="rec-main">
                <div className="rec-title">
                  {isActive && <span className="rec-dot" />} {r.title}
                  {r.sub ? <span className="muted"> · {r.sub}</span> : null}
                </div>
                <div className="muted">
                  {r.channelName} · {new Date(r.started).toLocaleString([], {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                  {' · '}
                  {fmtDuration(dur)}
                  {bytes ? ' · ' + fmtBytes(bytes) : ''}
                  {r.status === 'failed' ? ' · failed: ' + (r.error || '')
                    : r.archive ? ' · from catch-up' + (r.error ? '. ' + r.error : '')
                    : r.missing ? ` · ${Math.round(r.missing / 60)} min missing`
                    : ''}
                </div>
                {r.desc && <div className="muted small clamp2">{r.desc}</div>}
              </div>
              {isActive && canStop && (
                <>
                  {<button
                    className="btn ghost"
                    title="Keep recording 15 minutes longer than planned (a game running late)"
                    onClick={() =>
                      post(`/api/recordings/${r.id}/extend`, { minutes: 15 }).then(
                        (x) => toast(`Recording until ${fmtTime(x.until)}`),
                        (e) => toast(errMsg(e), 'error')
                      )}
                  >
                    +15 min
                  </button>}
                  <button
                    className="btn"
                    title="Stop recording now. What was recorded so far is kept."
                    onClick={async () => {
                      try {
                        await post(`/api/recordings/${r.id}/stop`)
                      } catch (e) { toast(errMsg(e), 'error') }
                      bump(['recordings'])
                    }}
                  ><Icon name="stop" size={16} />Stop</button>
                </>
              )}
              {true
                ? <>
                    <button
                      className="btn"
                      data-nav-default={r.id === playingId || undefined}
                      title={r.id === playingId ? 'It is playing now. Show the picture full screen.'
                        : isActive ? 'Watch it while it is still recording'
                        : 'Play this recording'}
                      onClick={() =>
                        player.open({ kind: 'recording', recording: r }, { mode: isCouch() ? 'full' : 'mini' })}
                    >
                      <Icon name={r.id === playingId ? 'fullscreen' : 'play'} size={16} />
                      {r.id === playingId ? 'Full screen' : 'Play'}
                    </button>
                    {canUseFiles && (
                      <button
                        className="btn ghost"
                        disabled={isActive}
                        title={isActive
                          ? 'It can be downloaded once it has finished recording'
                          : 'Save the recording file to this device'}
                        onClick={() => download(r)}
                      >
                        <Icon name="download" size={16} />
                        Download
                      </button>
                    )}
                    <button
                      title="Delete this recording from the server for good"
                      className="ib"
                      onClick={() => remove(r)}
                      aria-label="Delete"
                    >
                      <Icon name="trash" />
                    </button>
                  </>
                : null}
            </div>
          )
        })}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- series rules (server)

function SeriesRules () {
  const v = useDataVersion('rules', 'schedules')
  const [got, asking] = useAsync(() => get<SeriesRule[]>('/api/rules'), [v], undefined as SeriesRule[] | undefined)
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
          onClick={() => setEditing({ newOnly: true, keep: 0, padBefore: 2, padAfter: 5, enabled: true })}
        >
          <Icon name="plus" size={16} />
          New rule
        </button>
      </div>
      {!rules.length && (got || !asking) && (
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
                      : 'keep all'} · {r.padBefore} min before, {r.padAfter} min after
              </div>
            </div>
            <button
              title="Change the channel, whether repeats are skipped, how many recordings are kept, and the extra time"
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
                  'Stop recording it'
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
          </div>
        ))}
      </div>
      {editing && <RuleDialog rule={editing} onClose={() => setEditing(null)} />}
    </>
  )
}

function RuleDialog ({ rule, onClose }: { rule: Partial<SeriesRule>, onClose: () => void }) {
  const [r, setR] = useState(rule)
  const up = (p: Partial<SeriesRule>) => setR((x) => ({ ...x, ...p }))
  const [query, setQuery] = useState('')
  const [channels] = useAsync(
    async () => (query.trim().length >= 2 ? (await backend.search(query)).channels.slice(0, 12) : []),
    [query],
    [] as Channel[]
  )
  const [preview] = useAsync(
    async () =>
      (r.title && r.title.trim().length >= 2
        ? post<{ title: string, start: number, stop: number, channelName: string, sub?: string, ep?: string }[]>(
          '/api/rules/preview',
          { title: r.title, channelId: r.channelId, newOnly: r.newOnly }
        )
        : []),
    [r.title, r.channelId, r.newOnly],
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
        <label>Channel
          {r.channelId
            ? (
              <div className="row">
                <span className="grow">{r.channelName}</span>
                <button
                  title="Record it whichever channel shows it"
                  className="btn ghost small"
                  onClick={() => up({ channelId: undefined, channelName: undefined })}
                >
                  Any channel
                </button>
              </div>
            )
            : (
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Any channel (type to pick one)"
              />
            )}
        </label>
        {!r.channelId && channels.length > 0 && (
          <div className="menu inline">
            {channels.map((c) => (
              <button key={c.id} onClick={() => { up({ channelId: c.id, channelName: c.name }); setQuery('') }}>
                {c.name} <span className="muted small">· {c.group}</span>
              </button>
            ))}
          </div>
        )}
        <label
          className="check"
          title="Record only showings the guide marks as new. Guides that don't mark repeats record everything."
        >
          <input type="checkbox" checked={!!r.newOnly} onChange={(e) =>
            up({ newOnly: e.target.checked })} /> Skip repeats (when the guide marks them)
        </label>
        <div className="two">
          <label title="When there are more recordings of this series than this, the oldest are deleted">
            Keep
            <select value={String(r.keep ?? 0)} onChange={(e) => up({ keep: Number(e.target.value) })}>
              <option value="0">All recordings</option>
              {[1, 2, 3, 5, 10, 20].map((n) => <option key={n} value={n}>Newest {n}</option>)}
            </select></label>
          <label title="Start early and finish late, in case the programme doesn't run exactly to the guide's times">
            Extra time
            <span className="row">
              <input
                type="number"
                min={0}
                max={30}
                value={r.padBefore ?? 2}
                onChange={(e) => up({ padBefore: Number(e.target.value) })}
              /> before
              · <input
                type="number"
                min={0}
                max={60}
                value={r.padAfter ?? 5}
                onChange={(e) => up({ padAfter: Number(e.target.value) })}
              /> after (min)
            </span>
          </label>
        </div>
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
          <label className="check" title="Off: the rule is kept but records nothing until it is turned on again">
            <input type="checkbox" checked={r.enabled !== false} onChange={(e) =>
              up({ enabled: e.target.checked })} /> On
          </label>
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={!r.title?.trim() || busy}>Save</button>
        </div>
      </div>
    </div>
  )
}

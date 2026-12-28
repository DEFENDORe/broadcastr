// Recordings → Recorded: every recording there is, those of one show under one line, and what can be done with each.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import type { Recording, Schedule } from '@broadcastr/core/types'
import { byShow, canResume, isRecordingSeen, type Show } from '@broadcastr/core/lib/recordings'
import { fmtBytes, fmtDuration, fmtTime, errMsg } from '@broadcastr/core/lib/util'
import { playRecording } from '../../data/continuing'
import { closeVideo } from '../../player/controller'
import { playerStore, usePlayer, watching } from '../../player/state'
import { Failed } from '../../ui/Failed'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { toast, bump, appStore } from '../../app/state'
import { recordingsTab } from '../../app/nav'
import { canUseFiles } from '../../shell/shell'
import { backend } from '../../backend'
import { post } from '../../backend/http'
import { SeenTick, markSeen } from '../vod/Seen'
import { useMine } from './whose'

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
  if (!await ask(`Delete "${rec.title}"? This cannot be undone.`, 'Delete it', 'danger')) return
  // (played on, it ended a moment later in "This recording is no longer there")
  const { item } = playerStore.get()
  if (item?.kind === 'recording' && item.recording.id === rec.id) closeVideo()
  try { await backend.deleteRecording(rec.id) } catch (e) { toast(errMsg(e), 'error') }
}

const shortDay = (at: number) =>
  new Date(at).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })

function Row ({ r, playing, first, inShow, mine }: {
  r: Rec
  playing: boolean
  /** The highlight starts here */
  first: boolean
  /** Under its show, whose name is said there */
  inShow: boolean
  /** It is this profile's to stop and to delete */
  mine: boolean
}) {
  const isActive = !!r.active
  const dur = r.duration ?? ((r.ended ?? Date.now()) - r.started) / 1000
  const bytes = r.size ?? r.bytes
  const p = r.progress
  const seen = isRecordingSeen(r, p)
    const resume = !playing && canResume(p)
  const toggle = () => void markSeen('recording', [r.id], !seen)
  return (
    <div
      key={r.id} className="rec-item"
      // (a controller's X, or a remote's OK held down: seen or not, as with an episode)
      onKeyDown={(e) => {
        if (isActive || (e.key !== 'i' && e.key !== 'ContextMenu')) return
        e.preventDefault()
        e.stopPropagation()
        toggle()
      }}
    >
      <div className="rec-main">
        <div className="rec-title">
          {isActive && <span className="rec-dot" />}{' '}
          {inShow ? r.sub || shortDay(r.programmeStart ?? r.started) : r.title}
          {!inShow && r.sub ? <span className="muted"> · {r.sub}</span> : null}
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
        {p && !seen && p.position > 10 && (
          <div className="rec-left">
            <div className="bar"><div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} /></div>
            <small className="muted">{fmtDuration(Math.max(0, p.duration - p.position))} left</small>
          </div>
        )}
      </div>
      <button
        className="btn"
        data-nav-default={playing || first || undefined}
        title={playing ? 'It is playing now. Show the picture full screen.'
          : resume ? 'Carry on from where you stopped'
          : isActive ? 'Watch it while it is still recording'
          : 'Play this recording'}
        onClick={() => playRecording(resume ? r : { ...r, progress: undefined })}
      >
        <Icon name={playing ? 'fullscreen' : 'play'} size={16} />
        {playing ? 'Full screen' : resume ? `Resume (${fmtDuration(p.position)})` : 'Play'}
      </button>
      {resume && (
        <button className="btn ghost" title="Play it from the beginning" onClick={() => playRecording(r, 0)}>
          From the beginning
        </button>
      )}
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
      {!isActive && <SeenTick seen={seen} name={r.title} onToggle={toggle} />}
      {/* (not beside Play: one press beside it ended a recording that can't be gone on with) */}
      {isActive && mine && (
        <>
          <button
            className="btn ghost"
            title="Keep recording 15 minutes longer than planned (a game running late)"
            onClick={() =>
              post(`/api/recordings/${r.id}/extend`, { minutes: 15 }).then(
                (x) => toast(`Recording until ${fmtTime(x.until)}`),
                (e) => toast(errMsg(e), 'error')
              )}
          >
            +15 min
          </button>
          <button
            className="btn ghost rec-stop"
            title="Stop recording now. What was recorded so far is kept."
            onClick={async () => {
              if (!await ask(`Stop recording "${r.title}"? What was recorded so far is kept.`, 'Stop recording', 'danger')) {
                return
              }
              try {
                await post(`/api/recordings/${r.id}/stop`)
              } catch (e) { toast(errMsg(e), 'error') }
              bump(['recordings'])
            }}
          ><Icon name="stop" size={16} />Stop</button>
        </>
      )}
      {mine && (
        <button
          title="Delete this recording from the server for good"
          className="ib"
          onClick={() => remove(r)}
          aria-label="Delete"
        >
          <Icon name="trash" />
        </button>
      )}
    </div>
  )
}

/** A show with several recordings: one line that plays the next of them, and opens out to them all */
function ShowRow ({ show, open, first, playing, onToggle, children }: {
  show: Show<Rec>
  open: boolean
  first: boolean
  playing: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const { next, unseen, count } = show
  const resume = canResume(next.progress)
  const newest = Math.max(...show.recs.map((r) => r.started))
  return (
    <div className={'rec-show' + (open ? ' open' : '')}>
      <div className="rec-item">
        <button
          className="rec-main rec-fold"
          aria-expanded={open}
          title={open ? 'Fold them away' : 'Show all recordings of it'}
          onClick={onToggle}
        >
          <Icon name={open ? 'down' : 'right'} size={18} />
          <span>
            <span className="rec-title">
              {show.recs.some((r) => r.active) && <span className="rec-dot" />} {show.title}
            </span>
            <span className="muted">
              {count} recordings · {unseen ? `${unseen} not seen` : 'all seen'} · newest{' '}
              {new Date(newest).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
            </span>
          </span>
        </button>
        <button
          className="btn"
          data-nav-default={first || undefined}
          title={[next.title, next.sub].filter(Boolean).join(' · ')}
          onClick={() => playRecording(next, resume ? undefined : 0)}
          disabled={playing}
        >
          <Icon name="play" size={16} />
          {playing ? 'Playing' : resume ? 'Resume' : unseen ? 'Play next' : 'Play'}
        </button>
      </div>
      {open && <div className="rec-list">{children}</div>}
    </div>
  )
}

/** Which shows are opened out: for as long as the app is open */
let opened: ReadonlySet<string> = new Set()
const folded = (open: ReadonlySet<string>, key: string) => {
  const next = new Set(open)
  if (!next.delete(key)) next.add(key)
  return next
}

export function RecordingList () {
  const mine = useMine()
  const version = useDataVersion('recordings', 'progress')
  const now = useNow(5000)
  const active = usePlayer((s) => s.recording?.id)
  const playingId = usePlayer((s) => {
    const on = watching(s)
    return on?.kind === 'recording' ? on.recording.id : undefined
  })
  // While something is being recorded its size and length grow: refresh every few seconds. Otherwise
  // the list only changes when the server says so.
  const [growing, setGrowing] = useState(false)
  const [got, , failed] = useAsync(
    () => backend.recordings() as Promise<Rec[]>,
    [version, active, growing ? Math.floor(now / 5000) : 0],
    undefined as Rec[] | undefined
  )
  const recs = got ?? NO_RECS
  useEffect(() => { setGrowing(recs.some((r) => r.active)) }, [recs])
  const shows = useMemo(() => byShow(recs), [recs])
  const [open, setOpenHere] = useState(opened)
  const setOpen = (next: ReadonlySet<string>) => { opened = next; setOpenHere(next) }
  const schedVersion = useDataVersion('schedules')
  const [scheduled] = useAsync(
    // (one that is being recorded is in the list below: it isn't still to come)
    async () => (await backend.schedules()).filter((s) => s.status === 'pending'),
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
          <button className="btn small ghost" onClick={() => recordingsTab.set('upcoming')}>
            See what's coming up
          </button>
        </div>
      )}
      {failed && !got && <Failed failed={failed} what="The recordings" />}
      {!recs.length && got && (
        <div className="empty-card">
          <Icon name="record" size={36} />
          <p>
            No recordings yet. While watching a live channel, press the record button, or pick Record on a
            programme in the guide.
          </p>
        </div>
      )}
      <div className="rec-list">
        {shows.map((show, i) => {
          const holds = show.recs.some((r) => r.id === playingId)
          const row = (r: Rec, first: boolean, inShow = false) => (
            <Row key={r.id} r={r} playing={r.id === playingId} first={first} inShow={inShow} mine={mine(r)} />
          )
          // (nothing plays: the highlight begins on the first)
          const first = i === 0 && !recs.some((r) => r.id === playingId)
          if (show.count < 2) return show.recs.map((r, n) => row(r, first && n === 0))
          return (
            <ShowRow key={show.key} show={show} open={open.has(show.key)} first={first} playing={holds}
              onToggle={() => setOpen(folded(open, show.key))}>
              {show.recs.map((r) => row(r, false, true))}
            </ShowRow>
          )
        })}
      </div>
    </>
  )
}

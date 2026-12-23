// What ffmpeg is doing, and did: one card for each job.

import { useState, useRef, useEffect } from 'react'
import { fmtDuration, fmtBytes, errMsg } from '@broadcastr/core/lib/util'
import { get } from '../../backend/http'
import { useNowData, type FfJob } from '../../data/now'

const KIND_LABEL: Record<string, string> = {
  transcode: 'Converting video',
  remux: 'Repackaging',
  audio: 'Sound fix',
  record: 'Recording',
}

/** One running ffmpeg: what goes in, what it does to picture and sound, and how fast it's going */
export function FfCard ({ f, now }: { f: FfJob, now: number }) {
  const st = f.stats
  const slow = st.speed !== undefined && st.speed < 0.95 && (now - f.started) > 8000
  return (
    <div className="ff-card">
      <div className="ff-head">
        <span className={'pill ' + (f.kind === 'transcode' ? 'warn' : f.kind === 'record' ? 'bad' : 'info')}>
          {KIND_LABEL[f.kind] ?? f.kind}
        </span>
        <span className="ff-label grow">{f.label}</span>
        <span className="muted small">{fmtDuration((now - f.started) / 1000)}</span>
      </div>
      <dl className="ff-flow">
        <dt>In</dt><dd>{f.input}</dd>
        <dt>Picture</dt><dd>{f.video}</dd>
        <dt>Sound</dt><dd>{f.audio}</dd>
        <dt>Out</dt><dd>{f.output}</dd>
      </dl>
      <div className="ff-stats">
        <Stat
          label="Speed"
          value={st.speed !== undefined ? `${st.speed.toFixed(2)}×` : '–'}
          bad={slow}
          hint={slow ? 'Slower than real time: playback will stutter'
            : f.kind === 'record' || f.kind === 'audio' ? 'Live: about 1× is right'
            : 'Above 1× keeps ahead of playback'}
        />
        <Stat label="Frames/s" value={st.fps !== undefined ? String(Math.round(st.fps)) : '–'} />
        <Stat label="Processed" value={st.outTime !== undefined ? fmtDuration(st.outTime) : '–'} />
        <Stat label="Output" value={st.bitrate ?? '–'} />
        <Stat label="Size" value={st.size ? fmtBytes(st.size) : '–'} />
        {(st.dropped ?? 0) + (st.dup ?? 0) > 0 && (
          <Stat label="Dropped / dup" value={`${st.dropped ?? 0} / ${st.dup ?? 0}`} />
        )}
      </div>
      <FfDetails job={f} />
    </div>
  )
}

/** Admin-only: the exact ffmpeg command, and ffmpeg's own output (warnings and errors) */
function FfDetails ({ job }: { job: FfJob }) {
  const [show, setShow] = useState<'cmd' | 'out' | null>(null)
  const n = job.logLines ?? 0
  return (
    <div className="ff-details">
      <div className="ff-detail-btns">
        <button
          title="The exact ffmpeg command the server ran (provider logins are left out)"
          className={'linkish small' + (show === 'cmd' ? ' on' : '')}
          onClick={() => setShow(show === 'cmd' ? null : 'cmd')}
        >
          {show === 'cmd' ? 'Hide' : 'Show'} the command
        </button>
        <button
          title="What ffmpeg printed: where to look when a stream stutters or fails"
          className={'linkish small' + (show === 'out' ? ' on' : '')}
          onClick={() => setShow(show === 'out' ? null : 'out')}
        >
          {show === 'out' ? 'Hide' : 'Show'} ffmpeg output{n ? ` (${n} line${n === 1 ? '' : 's'})` : ''}
        </button>
      </div>
      {show === 'cmd' && <pre className="ff-cmd">{job.command}</pre>}
      {show === 'out' && <FfOutput id={job.id} live={!job.ended} />}
    </div>
  )
}

function FfOutput ({ id, live }: { id: number, live: boolean }) {
  const [lines, setLines] = useState<string[] | null>(null)
  const [err, setErr] = useState('')
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let alive = true
    const load = () => get<{ lines: string[] }>(`/api/admin/ffmpeg/${id}/output`)
      .then((r) => { if (alive) { setLines(r.lines); setErr('') } })
      .catch((e) => { if (alive) setErr(errMsg(e)) })
    void load()
    const t = live ? setInterval(load, 2000) : undefined
    return () => { alive = false; clearInterval(t) }
  }, [id, live])
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [lines])
  if (err) return <div className="muted small ff-out-note">{err}</div>
  if (!lines) return <div className="muted small ff-out-note">Loading…</div>
  if (!lines.length) {
    return (
      <div className="muted small ff-out-note">
        ffmpeg hasn't said anything
        {live ? ' yet' : ''}
        . No warnings or errors is a good sign.
      </div>
    )
  }
  return (
    <pre className="ff-cmd ff-out" ref={box}>
      {lines.map((l, i) => (
        <div key={i} className={/\[(error|fatal|panic)\]/.test(l) ? 'err' : /\[warning\]/.test(l) ? 'warn' : ''}>
          {l}
        </div>
      ))}
    </pre>
  )
}

const Stat = ({ label, value, bad, hint }: { label: string, value: string, bad?: boolean, hint?: string }) => (
  <div className={'ff-stat' + (bad ? ' bad' : '')} title={hint}><span>{label}</span><b>{value}</b></div>
)

/** Activity → Logs: the ffmpeg jobs that finished lately (a failed one shows why) */
export function RecentJobs () {
  const jobs = useNowData((x) => x.ffmpegRecent ?? [])
  const [open, setOpen] = useState<number | null>(null)
  const failed = jobs.filter((j) => j.error).length
  return (
    <section className="card-section ff-recent">
      <div className="section-head">
        <h3>Recent ffmpeg jobs</h3>
        <span className="muted small">
          {jobs.length ? `${jobs.length}${failed ? `, ${failed} failed` : ''}` : 'none yet'}
        </span>
      </div>
      {jobs.map((j) => (
        <div key={j.id} className={'ff-recent-row' + (j.error ? ' failed' : '')}>
          <button className="ff-recent-main" onClick={() => setOpen(open === j.id ? null : j.id)}>
            <span className={'pill ' + (j.error ? 'bad' : 'ok')}>{j.error ? `failed (${j.exitCode})` : 'done'}</span>
            <span className="grow">{j.label}</span>
            <span className="muted small">
              {KIND_LABEL[j.kind]
                ?? j.kind} · {fmtDuration(
                  ((j.ended ?? j.started) - j.started) / 1000
                )} · {new Date(j.ended ?? j.started).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </span>
          </button>
          {open === j.id && (
            <div className="ff-recent-detail">
              <dl className="ff-flow">
                <dt>In</dt>
                <dd>{j.input}</dd>
                <dt>Picture</dt>
                <dd>{j.video}</dd>
                <dt>Sound</dt>
                <dd>{j.audio}</dd>
                <dt>Out</dt>
                <dd>{j.output}</dd>
              </dl>
              {j.error && <pre className="ff-cmd err">{j.error}</pre>}
              <FfDetails job={j} />
            </div>
          )}
        </div>
      ))}
    </section>
  )
}

// Recordings → Coming up: everything broadcastr is waiting to do (reminders, scheduled recordings from the guide,
// and programmes to save from the provider's archive).

import { useEffect, useState } from 'react'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import { backend } from '../../backend'
import type { Schedule } from '@broadcastr/core/types'
import { player } from '../../player/controller'
import { Icon } from '../../ui/Icon'
import { toast, useApp } from '../../app/state'
import { bookRecording, clashText, covered, fixClash } from '../../app/clashes'
import { navigate, openDialog, recordingsTab } from '../../app/nav'
import { errMsg, dayLabel, fmtTime, untilLabel, DAY, HOUR } from '@broadcastr/core/lib/util'

const UPCOMING = ['pending', 'active']
const NONE: Schedule[] = []
/** Finished ones stay on the list for a day, so you can see what happened while you were away. */
const PAST_WINDOW = DAY

function lengthLabel (ms: number) {
  const mins = Math.round(ms / 60000)
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`
}

async function cancel (s: Schedule) {
  try { await backend.cancelSchedule(s.id) } catch (e) { toast(errMsg(e), 'error') }
}

/** Turns a reminder into a recording, or the other way round (the id carries the kind). */
async function switchKind (s: Schedule) {
  const kind = s.kind === 'remind' ? 'record' : 'remind'
  const swap = async () => {
    await backend.swapSchedule(s)
    toast(kind === 'record' ? `Will record ${s.title} instead.` : `Will remind you about ${s.title} instead.`)
  }
  if (kind === 'record') await bookRecording(s.channelId, s, swap)
  else try { await swap() } catch (e) { toast(errMsg(e), 'error') }
}

async function watch (s: Schedule) {
  const ch = await backend.channel(s.channelId)
  if (!ch) { toast('That channel is no longer in your sources.', 'error'); return }
  navigate('live')
  player.play({ kind: 'live', channel: ch }, { mode: 'dock' })
}

/** Programmes that have been shown already, waiting to be saved from the provider's archive or being saved */
function FromArchive ({ items, now, mine }: { items: Schedule[], now: number, mine: (s: Schedule) => boolean }) {
  return (
    <section className="sched-day">
      <h3>From catch-up</h3>
      <p className="muted small">
        Saved one at a time, when nobody needs your provider's stream. Start watching something and it waits
        for you. Recordings that were missed or cut short come here by themselves.
      </p>
      <div className="rec-list">
        {items.map((s) => {
          const on = s.status === 'active'
          return (
            <div key={s.id} className={'rec-item sched' + (on ? ' on' : '')}>
              <div className="sched-time">
                <b>
                  {on && s.percent !== undefined ? `${s.percent}%`
                    : on ? 'Saving'
                    : s.start > now ? 'Not on yet'
                    : s.stop > now ? 'Still on'
                    : 'Waiting'}
                </b>
                {on && s.percent !== undefined && <small>saved</small>}
              </div>
              <div className="rec-main">
                <div className="rec-title">
                  <span className="tag record">Record</span>
                  {s.title}
                  {s.sub ? <span className="muted"> · {s.sub}</span> : null}
                </div>
                <div className="muted">
                  {s.channelName} · {dayLabel(s.start, now)}
                  , {fmtTime(s.start)} – {fmtTime(s.stop)}
                </div>
                {s.instead && <div className="muted small">{s.instead}</div>}
                {!on && s.error && <div className="sched-clash small"><Icon name="info" size={14} />{s.error}</div>}
              </div>
              {mine(s) && (
                <button
                  className="ib"
                  onClick={() => cancel(s)}
                  aria-label={'Cancel ' + s.title}
                  title="Don't save this"
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function Upcoming () {
  const me = useApp((s) => s.user)
  // Recordings are for everybody to see, and to change for whoever set them up (or an admin)
  const mine = (s: Schedule) => !s.userId || s.userId === me?.id || me?.role === 'admin'
  const version = useDataVersion('schedules')
  const now = useNow(30_000)
  // (how far along one from the archive is isn't sent around: it is asked for while there is one)
  const [busy, setBusy] = useState(false)
  const tick = useNow(5000)
  const [got, asking] = useAsync(
    async () => (await backend.schedules()).sort((a, b) => a.start - b.start),
    [version, busy ? tick : 0],
    undefined as Schedule[] | undefined
  )
  const all = got ?? NONE
  useEffect(() => { setBusy(all.some((s) => s.archive && s.status === 'active')) }, [all])

  const upcoming = all.filter((s) => UPCOMING.includes(s.status))
  const past = all.filter((s) => !UPCOMING.includes(s.status) && s.stop > now - PAST_WINDOW).reverse()
  // What has been shown already has no time to wait for: it has a list of its own, the one being saved first
  const saving = upcoming.filter((s) => s.archive).sort((a, b) =>
    Number(b.status === 'active') - Number(a.status === 'active'))
  const days: { label: string, items: Schedule[] }[] = []
  for (const s of upcoming) {
    if (s.archive) continue
    const label = dayLabel(s.start, now)
    if (days[days.length - 1]?.label !== label) days.push({ label, items: [] })
    days[days.length - 1].items.push(s)
  }

  return (
    <>
      <p className="muted">
        {<>
          Reminders and recordings you set from the guide. Recordings are made by your broadcastr server, so
          they happen even with
              every app closed. Reminders pop up on whichever device you have broadcastr open on.</>}
      </p>

      <div className="row">
        <button
          className="btn ghost"
          title="Record a channel from one time to another, whatever is on"
          onClick={() => openDialog({ kind: 'byTime' })}
        >
          <Icon name="clock" size={16} />
          Record by time
        </button>
      </div>

      {!upcoming.length && (got || !asking) && (
        <div className="empty-card">
          <Icon name="bell" size={36} />
          <p>
            Nothing scheduled. In the guide, pick a programme that hasn't started yet and
            choose <b>Remind me</b> or <b>Record</b>
            .
          </p>
          <div className="row center">
            <button className="btn" onClick={() => navigate('live')}>
              <Icon name="guide" size={16} />
              Open the guide
            </button>
          </div>
        </div>
      )}

      {saving.length > 0 && <FromArchive items={saving} now={now} mine={mine} />}

      {days.map((d) => (
        <section key={d.label} className="sched-day">
          <h3>{d.label}</h3>
          <div className="rec-list">
            {d.items.map((s) => {
              const live = s.start <= now && s.stop > now
              return (
                <div key={s.id} className={'rec-item sched' + (s.status === 'active' ? ' on' : '')}>
                  <div className="sched-time">
                    <b>{fmtTime(s.start)}</b>
                    {/* The day heading already says when; close ones get a countdown, the rest their length */}
                    <small>
                      {s.status === 'active' ? 'recording'
                        : live ? 'on now'
                        : s.start - now < 12 * HOUR ? untilLabel(s.start, now)
                        : lengthLabel(s.stop - s.start)}
                    </small>
                  </div>
                  <div className="rec-main">
                    <div className="rec-title">
                      <span className={'tag ' + s.kind}>{s.kind === 'record' ? 'Record' : 'Remind'}</span>
                      {s.title}{s.byTime && <span className="muted"> · by time</span>}
                    </div>
                    <div className="muted">{s.channelName} · {fmtTime(s.start)} – {fmtTime(s.stop)}</div>
                    {s.clash
                      ? (
                        <div className={covered(s) ? 'muted small' : 'sched-clash small'}>
                          {!covered(s) && <Icon name="info" size={14} />}
                          {clashText(s)}
                        </div>
                      )
                      : s.status === 'pending' && s.error && (
                        <div className="sched-clash small"><Icon name="info" size={14} />{s.error}</div>
                      )}
                  </div>
                  {live && (
                    <button title="It is on now: watch it" className="btn" onClick={() => watch(s)}>
                      <Icon name="play" size={16} />
                      Watch
                    </button>
                  )}
                  {s.clash && mine(s) && (
                    <button
                      title="Choose which one to record, or find another showing"
                      className={'btn' + (covered(s) ? ' ghost' : '')}
                      onClick={() => void fixClash(s)}
                    >
                      Choose…
                    </button>
                  )}
                  {s.status === 'pending' && mine(s) && (
                    <button
                      className="btn ghost"
                      onClick={() => switchKind(s)}
                      title={s.kind === 'remind'
                        ? 'Have the server record it when it airs, instead of telling you'
                        : 'Just tell me when it starts, and do not record it'}
                    >
                      <Icon name={s.kind === 'remind' ? 'record' : 'bell'} size={16} />
                      {s.kind === 'remind' ? 'Record instead' : 'Remind instead'}
                    </button>
                  )}
                  {mine(s) && (
                    <button
                      className="ib"
                      onClick={() => cancel(s)}
                      aria-label={'Cancel ' + s.title}
                      title={s.kind === 'record' ? 'Cancel this recording' : 'Cancel this reminder'}
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      ))}

      {past.length > 0 && (
        <section className="sched-day">
          <div className="section-head">
            <h3>Finished</h3>
            {past.some(mine) && (
              <button
                title="Clear this list of finished and missed items (recordings themselves are kept)"
                className="btn ghost"
                onClick={() => { backend.clearFinishedSchedules().catch((e) => toast(errMsg(e), 'error')) }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="rec-list">
            {past.map((s) => (
              <div key={s.id} className="rec-item sched done">
                <div className="sched-time"><b>{fmtTime(s.start)}</b><small>{dayLabel(s.start, now)}</small></div>
                <div className="rec-main">
                  <div className="rec-title">
                    <span className={'tag ' + s.kind}>{s.kind === 'record' ? 'Record' : 'Remind'}</span>
                    {s.title}
                  </div>
                  <div className="muted">
                    {s.channelName} · {s.status === 'done' ? (s.kind === 'record' ? 'recorded' : 'notified')
                      : s.status === 'missed' ? 'missed'
                      : 'failed'}
                    {s.error ? ': ' + s.error : ''}
                  </div>
                </div>
                {s.kind === 'record' && s.status === 'done' && (
                  <button className="btn ghost" onClick={() => recordingsTab.set('recorded')}>Open recordings</button>
                )}
                {mine(s) && (
                  <button className="ib" onClick={() => cancel(s)} aria-label="Remove" title="Remove from this list">
                    <Icon name="close" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

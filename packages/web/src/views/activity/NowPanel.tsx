// Activity → "Right now": every stream the server is handling. Admins see who, how it's being
// delivered (direct / repackaged / converted), ffmpeg jobs, provider connections and server health,
// and can stop any stream (the player is told and doesn't reconnect).

import { useNowData, refreshNow, type NowSession } from '../../data/now'
import { get, post } from '../../backend/http'
import { useApp, useIsAdmin, toast, bump } from '../../app/state'
import { useNow } from '../../lib/hooks'
import { Icon } from '../../ui/Icon'
import { fmtBytes, fmtDuration, errMsg } from '@broadcastr/core/lib/util'
import { backend } from '../../backend'
import { player } from '../../player/controller'
import { usePlayer } from '../../player/state'
import type { Episode } from '@broadcastr/core/types'
import { FfCard } from './FfmpegJobs'

/** Joins a live channel someone is watching: it shares their connection to the provider, so it's free */
async function watchLive (channelId: string, name: string) {
  try {
    const ch = await backend.channel(channelId)
    if (!ch) { toast(`${name} is no longer available.`, 'error'); return }
    await player.play({ kind: 'live', channel: ch }, { mode: 'dock' })
  } catch (e) { toast(errMsg(e), 'error') }
}

/** Plays the same movie or episode (from your own place in it, if you've started it) */
async function watchItem (s: NowSession) {
  try {
    if (s.itemKind === 'movie') {
      const movie = await backend.movie(s.itemId)
      if (!movie) throw new Error(`${s.title} is no longer in the library.`)
      await player.play({ kind: 'movie', movie }, { mode: 'dock' })
    } else {
      const episode = await get<Episode>(`/api/episodes/${encodeURIComponent(s.itemId)}`)
      const series = await backend.series(episode.seriesKey)
      if (!series) throw new Error(`${s.title} is no longer in the library.`)
      await player.play({ kind: 'episode', episode, series }, { mode: 'dock' })
    }
  } catch (e) { toast(errMsg(e), 'error') }
}

/** What this window is playing, to mark "you're watching this" instead of offering it again */
const usePlayingKey = () => usePlayer((p) => {
  const it = p.item
  if (!it) return ''
  return it.kind === 'live' ? 'live:' + it.channel.id
    : it.kind === 'movie' ? 'movie:' + it.movie.id
    : it.kind === 'episode' ? 'episode:' + it.episode.id
    : ''
})

/** A card that starts playback when clicked (buttons inside it do their own thing) */
const clickable = (on: (() => void) | undefined, label: string) => on ? {
  role: 'button', tabIndex: 0, 'aria-label': label, title: label,
  onClick: (e: { target: EventTarget }) => { if (!(e.target as HTMLElement).closest('button')) on() },
  onKeyDown: (e: { key: string, target: EventTarget, preventDefault: () => void }) => {
    if ((e.key === 'Enter' || e.key === ' ') && !(e.target as HTMLElement).closest('button')) {
      e.preventDefault()
      on()
    }
  },
} : {}

const DELIVERY: Record<string, { label: string, cls: string }> = {
  direct: { label: 'Direct play', cls: 'ok' },
  remux: { label: 'Repackaged', cls: 'info' },
  transcode: { label: 'Converting', cls: 'warn' },
}

export function NowPanel ({ vitals }: { vitals?: React.ReactNode }) {
  const d = useNowData((x) => x)
  const admin = useIsAdmin()
  const kids = useApp((s) => !!s.user?.kids)
  const now = useNow(5000)
  const tuners = d.tuners ?? []
  const sessions = d.sessions ?? []
  const live = admin ? tuners.filter((t) => t.profile === 'original' || t.viewers > 0) : []
  const total = admin ? live.length + sessions.length : d.channels.length
  const playing = usePlayingKey()
  /** The name of a provider with no free connection (watching another of its movies would be refused) */
  const fullSource = (id?: string) => {
    const src = id ? d.sources.find((x) => x.id === id) : undefined
    return src?.full ? src.name : undefined
  }
  const stop = async (url: string, what: string) => {
    try {
      await post(url)
      toast(`Stopped ${what}.`)
      bump(['tuners'])
      void refreshNow()
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  return (
    <section className="now-panel">
      {vitals}
      <div className="section-head">
        <h2><span className={'now-dot' + (total ? ' on' : '')} />Right now</h2>
        <span className="muted small">{total ? `${total} stream${total > 1 ? 's' : ''}` : 'Nothing playing'}</span>
      </div>

      {admin && total === 0 && (
        <div className="now-empty muted">
          Nothing is playing or recording. Streams show up here as soon as anyone starts watching, on any device.
        </div>
      )}

      {/* everyone: which channels are on (handy when the provider is full: joining one is free) */}
      {!admin && d.channels.length > 0 && (
        <div className="now-list">
          {d.channels.map((c) => (
            <div
              key={c.channelId}
              className={'now-card' + (playing === 'live:' + c.channelId ? ' mine' : ' can-watch')}
              {...clickable(
                playing === 'live:' + c.channelId ? undefined : () => void watchLive(c.channelId, c.name),
                `Watch ${c.name}`
              )}
            >
              <div className="now-ico live"><Icon name="live2" size={20} /></div>
              <div className="now-main">
                <div className="now-title">{c.name}</div>
                <div className="muted small">{c.viewers} watching{c.recording ? ' · recording' : ''}</div>
              </div>
              <div className="now-side">
                <WatchButton
                  mine={playing === 'live:' + c.channelId}
                  onWatch={() => void watchLive(c.channelId, c.name)}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {admin && total > 0 && (
        <div className="now-list">
          {live.map((t) => {
            const parts = [t.video, t.audio].filter(Boolean).join(' / ')
            const mine = playing === 'live:' + t.channelId
            return (
              <div
                key={t.id}
                className={'now-card' + (mine ? ' mine' : ' can-watch')}
                {...clickable(
                  mine ? undefined : () => void watchLive(t.channelId, t.channelName),
                  `Watch ${t.channelName}`
                )}
              >
                <div className="now-ico live"><Icon name="live2" size={20} /></div>
                <div className="now-main">
                  <div className="now-title">
                    {t.channelName}
                    {t.profile !== 'original' && <span className="tag">{t.profile}</span>}
                    {t.recordings > 0 && <span className="tag rec"><span className="rec-dot" />REC</span>}
                  </div>
                  <div className="muted small">
                    {t.viewerNames?.length ? t.viewerNames.join(', ')
                      : t.viewers ? `${t.viewers} watching`
                      : t.recordings ? 'recording only'
                      : 'idle, closing soon'}
                  </div>
                  <div className="now-tags">
                    <span
                      className={'pill ' + (t.transcoding ? 'warn' : 'ok')}
                      title={t.transcoding
                        ? "The channel's sound (Dolby, DTS or MP2) is being converted to AAC so browsers can play it. The picture is untouched."
                        : 'Passed on exactly as the provider sends it: nothing is converted'}
                    >
                      {t.transcoding ? 'Audio converted' : 'Original'}
                    </span>
                    {parts && <span className="pill">{parts}</span>}
                    <span className="pill" title="How much data the channel is using, coming from your provider">
                      {(t.bitrate * 8 / 1e6).toFixed(1)} Mbit/s
                    </span>
                    <span
                      className="pill"
                      title="How far back viewers can rewind: the channel is kept on the server's disk for this long (how long is a server setting)"
                    >
                      {fmtDuration(t.bufferSeconds)} rewind
                    </span>
                    {t.status !== 'live' && (
                      <span className={'pill ' + (t.status === 'error' ? 'bad' : '')}>{t.status}</span>
                    )}
                  </div>
                  {t.error && <div className="error-text small">{t.error}</div>}
                </div>
                <div className="now-side">
                  <span className="muted small">{fmtDuration((now - t.started) / 1000)}</span>
                  <div className="now-btns">
                    <WatchButton mine={mine} onWatch={() => void watchLive(t.channelId, t.channelName)} />
                    <button
                      className="btn ghost small"
                      title="Close this channel for everyone watching it and free its provider connection. Their players are told, and don't reconnect by themselves."
                      onClick={() => void stop(`/api/admin/tuners/${t.id}/stop`, t.channelName)}
                    >
                      <Icon name="stop" size={12} />
                      Stop
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
          {sessions.map((s) => (
            <SessionCard
              key={s.id}
              s={s}
              now={now}
              mine={playing === `${s.itemKind}:${s.itemId}`}
              full={fullSource(s.sourceId)}
              onStop={() => void stop(`/api/admin/sessions/${encodeURIComponent(s.id)}/stop`, s.title)}
            />
          ))}
        </div>
      )}

      <div className="now-cols">
      {!kids && d.sources.some((s) => s.limit || s.inUse) && (
        <div className="now-sub card-section">
          <h3>Provider connections</h3>
          {d.sources.filter((s) => s.limit || s.inUse).map((s) => (
            <div key={s.id} className="conn-row">
              <span className="conn-name">{s.name}</span>
              <div className="conn-bar">
                {Array.from({ length: Math.max(s.limit, s.inUse) || 1 }, (_, i) => (
                  <span key={i} className={i < s.inUse ? 'used' : ''} />
                ))}
              </div>
              <span className={'small ' + (s.full ? 'error-text' : 'muted')}>
                {s.inUse} of {s.limit || '∞'}
                {s.full ? ' · full' : ''}
              </span>
              {admin && s.users?.length ? <span className="muted small conn-users">{s.users.join(', ')}</span> : null}
            </div>
          ))}
        </div>
      )}

      {admin && (d.ffmpeg?.length ?? 0) > 0 && (
        <div className="now-sub card-section">
          <div className="section-head">
            <h3>ffmpeg</h3>
            <span className="muted small">{d.ffmpeg!.length} running</span>
          </div>
          {d.ffmpeg!.map((f) => <FfCard key={f.id} f={f} now={now} />)}
        </div>
      )}
      </div>
    </section>
  )
}

function WatchButton ({ mine, onWatch, blocked }: { mine: boolean, onWatch: () => void, blocked?: string }) {
  if (mine) return <span className="pill ok now-mine"><Icon name="play" size={10} />You're watching</span>
  return (
    <button
      className="btn small"
      onClick={onWatch}
      disabled={!!blocked}
      title={blocked ? `All of ${blocked}'s connections are in use` : undefined}
    >
      <Icon name="play" size={12} />Watch
    </button>
  )
}

function SessionCard ({ s, now, mine, full, onStop }: {
  s: NowSession
  now: number
  mine: boolean
  full?: string
  onStop: () => void
}) {
  const d = DELIVERY[s.mode] ?? { label: s.mode, cls: '' }
  // Unlike live TV, a movie or episode is a stream of its own: from a provider it needs a free connection
  const playable = s.itemKind === 'movie' || s.itemKind === 'episode'
  const blocked = s.kind !== 'library' && !!full
  const watch = playable && !mine && !blocked ? () => void watchItem(s) : undefined
  return (
    <div
      className={'now-card' + (mine ? ' mine' : watch ? ' can-watch' : blocked ? ' blocked' : '')}
      {...clickable(watch, `Watch ${s.title}`)}
    >
      <div className={'now-ico ' + (s.kind === 'library' ? 'lib' : 'vod')}>
        <Icon name={s.itemKind === 'episode' ? 'series' : 'movie'} size={20} />
      </div>
      <div className="now-main">
        <div className="now-title">{s.title}</div>
        <div className="muted small">{[s.userName, s.client].filter(Boolean).join(' · ')}</div>
        {blocked && <div className="muted small">No free {full} connection to watch this as well</div>}
        <div className="now-tags">
          <span className={'pill ' + d.cls}>{d.label}</span>
          <span
            className="pill"
            title={s.kind === 'library'
              ? 'From your own folders or media server: no provider connection is used'
              : "From your provider: it uses one of the account's connections"}
          >
            {s.kind === 'library' ? 'Your library' : 'Provider'}
          </span>
          <span className="pill" title="How much has been sent to the device so far">{fmtBytes(s.bytes)} sent</span>
        </div>
      </div>
      <div className="now-side">
        <span className="muted small">{fmtDuration((now - s.started) / 1000)}</span>
        <div className="now-btns">
          {playable && (
            <WatchButton mine={mine} onWatch={() => void watchItem(s)} blocked={blocked ? full : undefined} />
          )}
          <button
            className="btn ghost small"
            onClick={onStop}
            title="Stop this stream. The device playing it is told, and doesn't start it again by itself."
          >
            <Icon name="stop" size={12} />
            Stop
          </button>
        </div>
      </div>
    </div>
  )
}

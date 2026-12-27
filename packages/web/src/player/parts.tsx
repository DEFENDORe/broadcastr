// Small pieces both players are made of: the spinner, the volume, and what to do about an error.

import type { Channel } from '@broadcastr/core/types'
import { toast } from '../app/state'
import { CloseX } from '../ui/CloseX'
import { Icon } from '../ui/Icon'
import { closeVideo, player } from './controller'
import { itemTitle, type playerStore } from './state'

export function Spinner ({ big }: { big?: boolean }) {
  return (
    <svg className={'pspin' + (big ? ' big' : '')} viewBox="0 0 50 50" aria-label="Loading">
      <circle cx="25" cy="25" r="20" />
    </svg>
  )
}

/** Errors with something to do about them: retry, the next channel, or (provider full) a channel already playing */
export function ErrorCard ({ item, message, busy, full }: {
  item: NonNullable<ReturnType<typeof playerStore.get>['item']>
  message: string
  busy: { channelId: string, name: string, viewers: number, recording: boolean }[]
  /** Over the full-screen picture: then the highlight stays on what is here, not on the buttons behind it */
  full: boolean
}) {
  const join = async (id: string) => {
    try {
      const r = await fetch(`/api/channels/${encodeURIComponent(id)}`, { credentials: 'same-origin' })
      if (!r.ok) throw new Error()
      const ch = await r.json() as Channel
      void player.play({ kind: 'live', channel: ch }, { here: true })
    } catch { toast("Couldn't open that channel.", 'error') }
  }
  return (
    <div className="pc-error" onClick={(e) => e.stopPropagation()} data-nav-scope={full || undefined}>
      <CloseX onClose={() => closeVideo()} label="Close the player" />
      <div className="pc-error-card">
        <div className="pc-error-icon"><Icon name="info" size={26} /></div>
        <div className="pc-error-title">{itemTitle(item)}</div>
        <p>{message}</p>
        {busy.length > 0 && (
          <div className="pc-busy">
            <div className="pc-busy-head">Playing now (no extra connection needed)</div>
            {busy.map((b) => (
              <button
                title="Watch this channel instead: it is already open, so it needs no extra provider connection"
                key={b.channelId}
                className="pc-busy-row"
                onClick={() => void join(b.channelId)}
              >
                <Icon name="play" size={14} /><span className="grow">{b.name}</span>
                <span className="muted small">
                  {b.recording ? 'recording' : ''}
                  {b.recording && b.viewers ? ' · ' : ''}
                  {b.viewers ? `${b.viewers} watching` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="row center">
          <button title="Ask for the stream again" className="btn" data-nav-default onClick={() => player.tryAgain()}>
            <Icon name="refresh" size={16} />
            Try again
          </button>
          {item.kind === 'live' && (
            <button
              title="Try the next channel in the list"
              className="btn ghost"
              onClick={() => player.channelStep(1)}
            >
              Next channel
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export function Volume ({ muted, volume }: { muted: boolean, volume: number }) {
  const v = muted ? 0 : volume
  return (
    <div className="pvol">
      <button
        className="pbtn"
        onClick={() => player.setMuted(!muted)}
        aria-label={muted ? 'Unmute' : 'Mute'}
        title={muted ? 'Unmute (M)' : 'Mute (M)'}
      >
        <Icon name={muted || volume === 0 ? 'mute' : 'volume'} />
      </button>
      <div className="pvol-slider">
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={v}
          aria-label="Volume"
          aria-valuetext={`${Math.round(v * 100)}%`}
          style={{ ['--v' as string]: `${v * 100}%` }}
          onChange={(e) => player.setVolume(Number(e.target.value))}
        />
      </div>
    </div>
  )
}

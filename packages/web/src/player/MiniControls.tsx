// The small player along the bottom while you browse.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { fmtTime } from '@broadcastr/core/lib/util'
import { useNow, useEpgVersion } from '../lib/hooks'
import { useCouch } from '../input/couch'
import { drivenOf, useRemotes } from '../app/remotes'
import { unfollow } from '../app/together'
import { useMirrored } from '../app/togetherStore'
import { openRemote, RemoteButton } from '../ui/Remote'
import { DEVICE_ICONS } from '../ui/remoteParts'
import { findAt, epg } from '../guide/epg'
import { useInk } from '../ui/Logo'
import { Icon, SkipIcon } from '../ui/Icon'
import { goToNowPlaying } from '../app/nowPlaying'
import { imageUrl } from '../ui/imageUrl'
import { playingGuide } from './channelGuide'
import { player } from './controller'
import { usePlayer, itemTitle } from './state'
import { rewoundTo, MiniProgress, PlayClock, Behind } from './position'
import { AirplayButton } from './airplay'
import { usePip, togglePip, PipButton } from './pip'
import { MiniPicture } from './MiniPicture'
import { Spinner, Volume } from './parts'
import { toggleFull } from './fullscreen'

/**
 * The bar along the bottom while you browse: a small picture, what's playing, and the controls. (TV layout: a
 * picture in the corner.) While it shows what another device shows, it is that device's bar as well: in the app's
 * own colour, and its middle opens the remote.
 */
export function MiniControls () {
  const s = usePlayer((p) => ({
    item: p.item,
    status: p.status,
    error: p.error,
    hasDuration: p.duration > 0,
    live: p.live,
    timeshift: p.timeshift,
    atLive: p.atLive,
    muted: p.muted,
    volume: p.volume,
    recording: p.recording,
  }))
  const now = useNow(15_000)
  const rewound = usePlayer(rewoundTo)
  const pip = usePip()
  const couch = useCouch()
  const mirrored = useMirrored()
  const there = useRemotes(drivenOf)
  useEpgVersion()
  const item = s.item!
  const isLive = item.kind === 'live'
  const epgKey = usePlayer(playingGuide)
  const programme = epgKey ? findAt(epg.get(epgKey), rewound || now) : undefined
  const playing = s.status === 'playing' || s.status === 'buffering'
  const loading = s.status === 'loading' || s.status === 'buffering'
  const vod = !s.live && s.hasDuration
  const canSeek = s.timeshift || vod
  const logo = item.kind === 'live' || item.kind === 'catchup' ? item.channel.logo : undefined
  const [ink, inked] = useInk(logo)
  const sub = s.error ? s.error
    : isLive ? (programme ? `${programme.title} · ${fmtTime(programme.start)}–${fmtTime(programme.stop)}` : 'Live TV')
      : item.kind === 'episode' ? `S${item.episode.season} · E${numberOf(item.episode)}  ${item.episode.title}`
        : item.kind === 'catchup' ? `${item.programme.title} · catch-up`
          : item.kind === 'movie' ? [item.movie.year, 'Movie'].filter(Boolean).join(' · ')
            : item.kind === 'recording' ? `Recording · ${item.recording.channelName ?? ''}` : ''
  if (couch) {
    return (
      <MiniPicture title={itemTitle(item)} sub={sub} error={!!s.error} loading={loading} paused={s.status === 'paused'}>
        <MiniProgress vod={vod} programme={programme} />
      </MiniPicture>
    )
  }
  return (
    <>
      <MiniProgress vod={vod} programme={programme} />
      {pip
        ? (
          <button
            className="mb-pip"
            onClick={() => togglePip()}
            aria-label="Bring the video back from picture in picture"
            title="Playing in a floating window. Click to bring it back."
          >
            <Icon name="pip" size={18} /><span>PiP</span>
          </button>
        )
        : (
          <button
            className="mb-thumb"
            onClick={() => player.setMode('full')}
            aria-label="Open the player"
            title="Open the big player"
          >
            {loading && !s.error && <span className="mb-spin"><Spinner /></span>}
            <span className="mb-expand"><Icon name="fullscreen" size={18} /></span>
          </button>
        )}
      <button
        className="mb-info"
        onClick={() => (mirrored ? openRemote() : goToNowPlaying())}
        title={s.error ?? (mirrored
          ? `Open the remote for ${mirrored.name}`
          : 'Go to what is playing: its channel in the guide, or its movie or show page')}
      >
        {mirrored && (
          <span className="device-icon"><Icon name={there ? DEVICE_ICONS[there.kind] : 'devices'} size={20} /></span>
        )}
        {logo && !mirrored && (
          <img
            className="mb-logo"
            data-ink={ink || undefined}
            src={imageUrl(logo, 80)}
            alt=""
            referrerPolicy="no-referrer"
            onLoad={inked}
            onError={(e) => { e.currentTarget.style.display = 'none' }}
          />
        )}
        <span className="mb-text">
          <span className="mb-title">{itemTitle(item)}</span>
          {(sub || mirrored) && (
            <span className={'mb-sub' + (s.error ? ' err' : '')}>
              {mirrored && !s.error ? `Mirroring ${mirrored.name}` : sub}
            </span>
          )}
        </span>
      </button>
      <div className="mb-transport">
        {isLive && (
          <button
            className="pbtn hide-xs"
            onClick={() => player.channelStep(-1)}
            aria-label="Previous channel"
            title="The channel above this one in the list you started from"
          >
            <Icon name="up" />
          </button>
        )}
        {canSeek && (
          <button
            className="pbtn hide-xs"
            onClick={() => player.skip(-10)}
            aria-label="Back 10 seconds"
            title="Back 10 seconds (← in full screen; J goes back 30)"
          >
            <SkipIcon dir="back" seconds={10} />
          </button>
        )}
        <button
          className="pbtn mb-play"
          onClick={() => player.togglePlay()}
          aria-label={s.error ? 'Try again' : playing ? 'Pause' : 'Play'}
          title={s.error ? 'Try again (Space)' : playing ? 'Pause (Space)' : 'Play (Space)'}
        >
          <Icon name={s.error ? 'refresh' : playing ? 'pause' : 'play'} size={22} />
        </button>
        {canSeek && (
          <button
            className="pbtn hide-xs"
            onClick={() => player.skip(30)}
            aria-label="Forward 30 seconds"
            title="Forward 30 seconds (L)"
          >
            <SkipIcon dir="forward" seconds={30} />
          </button>
        )}
        {isLive && (
          <button
            className="pbtn hide-xs"
            onClick={() => player.channelStep(1)}
            aria-label="Next channel"
            title="The channel below this one in the list you started from"
          >
            <Icon name="down" />
          </button>
        )}
      </div>
      <div className="mb-right">
        {s.recording && (
          <span
            className="pbadge rec hide-sm"
            title={`The server is recording this channel until ${fmtTime(s.recording.until)}`}
          >
            <span className="rec-dot" />
            REC
          </span>
        )}
        {vod && <span className="pc-time hide-sm"><PlayClock whole /></span>}
        {s.live && s.timeshift && !s.atLive && (
          <button
            className="live-chip hide-sm"
            onClick={() => player.goLive()}
            title="You are behind the live broadcast by this much (paused or rewound). Click to catch up to live."
          >
            <span className="dot" />
            <Behind />
          </button>
        )}
        {s.live && (s.atLive || !s.timeshift) && (
          <span className="live-chip at hide-sm" title="You are watching the live broadcast">
            <span className="dot" />
            LIVE
          </span>
        )}
        <span className="hide-sm"><Volume muted={s.muted} volume={s.volume} /></span>
        <PipButton className="pbtn hide-xs" size={20} />
        <AirplayButton className="pbtn hide-xs" size={20} />
        {mirrored
          ? (
            <button className="btn small mb-remote" onClick={openRemote} title={`Open the remote for ${mirrored.name}`}>
              <Icon name="remote" size={16} />
              <span className="hide-xs">Remote</span>
            </button>
          )
          : <RemoteButton className="pbtn hide-xs" size={20} />}
        <button
          className={'pbtn' + (mirrored ? ' hide-xs' : '')}
          onClick={() => toggleFull('mini')}
          aria-label="Full screen"
          title="Full screen (F)"
        >
          <Icon name="fullscreen" size={20} />
        </button>
        <button
          className="pbtn"
          // (the picture here goes; the other device plays on, and is still controlled from here)
          onClick={() => { if (mirrored) unfollow(true); void player.stop() }}
          aria-label={mirrored ? 'Stop mirroring' : 'Stop and close'}
          title={mirrored
            ? `Stop showing it here. It plays on, and this is still the remote for ${mirrored.name}.`
            : 'Stop playing and close the player'}
        >
          <Icon name="close" size={20} />
        </button>
      </div>
    </>
  )
}

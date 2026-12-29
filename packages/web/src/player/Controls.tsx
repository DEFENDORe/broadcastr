// The controls over the picture, docked and full screen.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { useRef } from 'react'
import { canCatchup } from '@broadcastr/core/lib/catchup'
import { fmtTime, clamp } from '@broadcastr/core/lib/util'
import { useNow, useEpgVersion } from '../lib/hooks'
import { findAt, findNext, epg } from '../guide/epg'
import { useInk } from '../ui/Logo'
import { useCouch } from '../input/couch'
import { useKeyboard, useRemote } from '../input/mode'
import { ask } from '../ui/ask'
import { toast } from '../app/state'
import { openRemote, RemoteButton } from '../ui/Remote'
import { Icon, SkipIcon } from '../ui/Icon'
import { imageUrl } from '../ui/imageUrl'
import { PadKey } from '../ui/ButtonHints'
import { playingGuide } from './channelGuide'
import { player, smallMode, closeVideo } from './controller'
import { usePlayer, isTv, itemTitle } from './state'
import { useSleepLabel } from './sleep'
import { useMirrored, useTogether } from '../app/togetherStore'
import { pictureTags } from './pictureTags'
import { toLastChannel } from './lastChannel'
import { rewoundTo, Behind, PlayClock } from './position'
import { useFullscreen, toggleFull } from './fullscreen'
import { Timeline } from './Timeline'
import { isPhone, FillButton } from './fill'
import { AirplayButton } from './airplay'
import { PipButton } from './pip'
import { PlayerPanel } from './PlayerPanel'
import { Working } from './Working'
import { streamsOf } from './streams'
import { usePlayingGame } from './StatsPanel'
import { usePlayingAbout } from './AboutPanel'
import { isSide } from './SidePanel'
import { Spinner, ErrorCard, Volume } from './parts'
import { screenDoc } from '../shell/shell'

export type Variant = 'dock' | 'full' | 'mini'

/** What is open over the picture: the list of channels (ChannelsPanel.tsx), or a page of the panel (PlayerPanel.tsx) */
export type Panel = 'channels'
  | 'settings' | 'quality' | 'audio' | 'subs' | 'version' | 'info' | 'record' | 'sleep' | 'even' | 'together'
  | 'speed' | 'subTiming' | 'shape'
  | 'stats' | 'about'

export function Controls ({ variant, sideways, panel, setPanel, onBar }: {
  variant: Variant
  sideways?: boolean
  panel: Panel | null
  setPanel: (p: Panel | null) => void
  /** The highlight is on one of the buttons or on the seek bar, not on the picture */
  onBar: 'buttons' | 'seek' | null
}) {
  const s = usePlayer((p) => ({
    item: p.item,
    status: p.status,
    error: p.error,
    busy: p.busy,
    timeshift: p.timeshift,
    live: p.live,
    hasDuration: p.duration > 0,
    atLive: p.atLive,
    muted: p.muted,
    volume: p.volume,
    recording: p.recording,
    reconnecting: p.reconnecting,
    waiting: p.waiting,
    subtitles: p.subtitles.length,
    subtitle: p.subtitle,
  }))
  const now = useNow(5000)
  const sleep = useSleepLabel()
  const inStep = useMirrored()
  const led = useTogether((t) => t.led)
  const rewound = usePlayer(rewoundTo)
  const tags = usePlayer(pictureTags)
  const streams = usePlayer(streamsOf)
  useEpgVersion()
  const item = s.item!
  const epgKey = usePlayer(playingGuide)
  const showTime = rewound || now
  const programme = epgKey ? findAt(epg.get(epgKey), showTime) : undefined
  const next = epgKey && item.kind === 'live' ? findNext(epg.get(epgKey), showTime) : undefined
  // Is it a game? Then its numbers are a button away
  const game = usePlayingGame()
  const about = usePlayingAbout()
  const playing = s.status === 'playing' || s.status === 'buffering'
  const loading = s.status === 'loading' || s.status === 'buffering'
  const canSeek = s.timeshift || (!s.live && s.hasDuration)
  const isLive = item.kind === 'live'
  // The provider's archive has the beginning of it: the bar goes back to there
  const fromStart = item.kind === 'live' && !!programme && canCatchup(item.channel, programme.start, now)
  const canRecord = isLive && s.timeshift
  // (one press too many ended it for good)
  const stopRecording = async () => {
    if (!await ask('Stop recording? What was recorded so far is kept.', 'Stop recording', 'danger')) return
    void player.recorder.stop()
  }
  const logo = item.kind === 'live' ? item.channel.logo : undefined
  const [ink, inked] = useInk(logo)

  const subtitle = item.kind === 'live'
    ? (programme ? `${programme.title} · ${fmtTime(programme.start)}–${fmtTime(programme.stop)}` : item.channel.name)
    : item.kind === 'episode' ? `S${item.episode.season} · E${numberOf(item.episode)}  ${item.episode.title}`
      : item.kind === 'catchup' ? `Catch-up · ${new Date(item.programme.start).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(item.programme.start)}–${fmtTime(item.programme.stop)}`
      : ''
  const progPct = programme && isLive
    ? clamp((showTime - programme.start) / (programme.stop - programme.start), 0, 1) * 100
    : null

  // A mouse click on the big picture pauses, a finger only brings the controls: that is its one way to see what is on
  // and how far it is, and every such look paused it
  const byFinger = useRef(false)
  const toggle = (p: Panel) => setPanel(panel === p ? null : p)
  const fs = useFullscreen()
  // Phone held sideways: it's full screen for as long as it's held that way, so there's nothing to
  // go back or shrink to (turning the phone upright does that). The browser's own full screen keeps its exit.
  const held = !!sideways && !fs
  // The TV layout: Back, the D-pad and the triggers do what these buttons do, so only what has no
  // button of its own is on the bar
  const tvLayout = useCouch()
  const couch = tvLayout && variant === 'full'
  // A remote has no button to hold for closing it (a controller's View): the bar has one
  const remote = useRemote()
  const keyboard = useKeyboard()
  const tv = isTv(item)
  const channelButtons = (
    <>
      <button
        className="pbtn"
        onClick={() => setPanel('channels')}
        aria-label="Channels"
        title="Channels (C): see what is on elsewhere, over the picture"
      >
        <Icon name="list" />
      </button>
      <button
        className="pbtn hide-xs"
        onClick={() => { void toLastChannel() }}
        aria-label="Last channel"
        title="Last channel (Backspace): back to the one you watched before this; press again to return"
      >
        <Icon name="swap" />
      </button>
    </>
  )

  // A game's numbers and what TMDB knows of what plays. In the TV layout right after Play, where the highlight
  // starts: they were at the far end of the bar, a dozen presses away while a game was on.
  const gameButton = (
    <>
      {game && !(tvLayout && variant === 'dock') && (
        <button
          className={'pbtn' + (panel === 'stats' ? ' on' : '')}
          onClick={() => toggle('stats')}
          aria-label="Game stats"
          title={`${game.away.short} at ${game.home.short}: the score by period, who scored, and the teams' and players' numbers`}
        >
          <Icon name="trophy" />
        </button>
      )}
    </>
  )
  const aboutButton = (
    <>
      {about && !(tvLayout && variant === 'dock') && (
        <button
          className={'pbtn' + (panel === 'about' ? ' on' : '')}
          onClick={() => toggle('about')}
          aria-label={`About ${about.title}`}
          title={`About ${about.title}: what it is about and who is in it, beside the picture`}
        >
          <Icon name="info" />
        </button>
      )}
    </>
  )
  // (next to Play in the TV layout: turning them on in the middle of a film is a few presses, not a dozen)
  const subsButton = s.subtitles > 0 && (
    <button
      className={'pbtn hide-xs' + (s.subtitle >= 0 ? ' on' : '')}
      onClick={() => toggle('subs')}
      aria-label="Subtitles"
      title="Subtitles: choose a language or turn them off"
    >
      <Icon name="cc" />
    </button>
  )
  const nextButton = item.kind === 'episode' && (
    <button
      className={variant === 'full' ? 'pbtn' : 'pbtn hide-sm'}
      onClick={(e) => {
        // (back to the picture: left on this button, OK for "Skip intro" went on to yet another episode)
        if (couch) e.currentTarget.closest<HTMLElement>('.player-frame')?.focus({ preventScroll: true })
        void player.episodeStep(1).then((found) => { if (!found) toast('That was the last episode there is.') })
      }}
      aria-label="Next episode"
      title="Next episode"
    >
      <Icon name="next" />
    </button>
  )
  // What the arrows and OK do where the highlight is: on a list or the seek bar they are not the picture's
  const listOpen = !!panel && !isSide(panel) && panel !== 'channels'
  return (
    <div className="pc">
      <div
        className="player-click"
        onPointerDown={(e) => { byFinger.current = e.pointerType === 'touch' }}
        onClick={() => {
          const finger = byFinger.current
          byFinger.current = false
          // (the game's numbers aren't over the picture: they stay)
          if (panel && !isSide(panel)) { setPanel(null); return }
          if (variant === 'dock') player.setMode('full'); else if (!finger) player.togglePlay()
        }}
      />
      <div className="pc-scrim" />

      {/* top: what's playing */}
      <div className="pc-top">
        {variant === 'full' && !held && !couch && (
          <button
            className="pbtn"
            onClick={() => toggleFull('full')}
            aria-label="Back"
            title="Back to the page (it keeps playing in the small player)"
          >
            <Icon name="arrowLeft" />
          </button>
        )}
        {logo && (
          <img
            className="pc-logo"
            data-ink={ink || undefined}
            src={imageUrl(logo, 80)}
            alt=""
            referrerPolicy="no-referrer"
            onLoad={inked}
            onError={(e) => { e.currentTarget.style.display = 'none' }}
          />
        )}
        <div className="pc-titles">
          <div className="pc-title">
            {variant === 'full' && item.kind === 'live' && item.channel.num !== undefined && (
              <span className="pc-num">{item.channel.num}</span>
            )}
            {itemTitle(item)}
          </div>
          {subtitle && <div className="pc-sub">{subtitle}</div>}
          {progPct !== null && <div className="pc-prog"><div style={{ width: progPct + '%' }} /></div>}
          {variant === 'full' && next && <div className="pc-next"><b>Next</b>{fmtTime(next.start)} {next.title}</div>}
        </div>
        {variant === 'full' && (
          <div className="pc-aside hide-sm">
            <span className="pc-clock">{fmtTime(now)}</span>
            {tags.length > 0 && (
              <span className="pc-tags" title="The picture and sound as they arrive here">
                {tags.map((t) => <span key={t}>{t}</span>)}
              </span>
            )}
          </div>
        )}
        <div className="pc-top-actions">
          {!held && !couch && <AirplayButton className="pbtn" />}
          {!held && !couch && <RemoteButton className="pbtn" />}
          {variant === 'full' && !held && !couch && (
            <button
              className="pbtn hide-xs"
              onClick={() => player.setMode('mini')}
              aria-label="Mini player"
              title="Shrink to the bar along the bottom and keep browsing"
            >
              <Icon name="mini" />
            </button>
          )}
          {(!couch || remote) && (
            <button
              className="pbtn"
              onClick={() => closeVideo()}
              aria-label="Stop and close"
              title="Stop playing and close the player"
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      </div>

      {/* status badges */}
      <div className="pc-badges">
        {s.recording && (
          <span
            className="pbadge rec"
            title="The server is recording this channel. It carries on if you change channel or close the app; stop it with the square button."
          >
            <span className="rec-dot" />
            REC until {fmtTime(s.recording.until)}
          </span>
        )}
        {sleep && (
          <span className="pbadge sleep-badge" title="The sleep timer is on. Change it in the playback options.">
            <Icon name="moon" size={14} />
            {sleep}
          </span>
        )}
        {(inStep || led.length > 0) && (
          <button
            className="pbadge step-badge"
            onClick={(e) => { e.stopPropagation(); if (inStep) openRemote(); else setPanel('together') }}
            title={inStep
              ? `This device shows what ${inStep.name} shows, at the same moment. Open its remote.`
              : 'These devices show the same at the same moment. Click to end it.'}
          >
            <Icon name="devices" size={14} />
            {inStep
              ? `In step with ${inStep.name}`
              : `In step: ${led.length > 2 ? `${led.length} devices` : led.join(', ')}`}
          </button>
        )}
        {s.reconnecting > 0 && !s.waiting && !s.error && !loading && (
          <span
            className="pbadge"
            title="What was playing stopped. It is being asked for again; the number is the attempt."
          >
            Reconnecting… (
            {s.reconnecting}
            )
          </span>
        )}
        {s.waiting && !s.error && !loading && (
          <span
            className="pbadge"
            title="Providers go on counting a stream for a while after it has ended. The server asks again every few seconds."
          >
            Your provider says all its streams are in use. Trying again…
          </span>
        )}
      </div>

      {/* centre: big transport (hidden on small players, where the bar has them) */}
      {!s.error && (
        <div className={'pc-center' + (loading ? ' busy' : '')}>
          {canSeek && (
            <button
              className="pbtn ring hide-sm"
              onClick={() => player.skip(-10)}
              aria-label="Back 10 seconds"
              title="Back 10 seconds (← in full screen; J goes back 30)"
            >
              <SkipIcon dir="back" seconds={10} size={30} />
            </button>
          )}
          {loading
            ? <div className="pc-loading"><Spinner big /><Working /></div>
            : (
              <button
                className="pbtn ring big"
                onClick={() => player.togglePlay()}
                aria-label={playing ? 'Pause' : 'Play'}
                title={playing ? 'Pause (Space)' : 'Play (Space)'}
              >
                <Icon name={playing ? 'pause' : 'play'} size={34} />
              </button>
            )}
          {canSeek && (
            <button
              className="pbtn ring hide-sm"
              onClick={() => player.skip(30)}
              aria-label="Forward 30 seconds"
              title="Forward 30 seconds (L)"
            >
              <SkipIcon dir="forward" seconds={30} size={30} />
            </button>
          )}
        </div>
      )}

      {s.error && <ErrorCard item={item} message={s.error} busy={s.busy} full={variant === 'full'} />}

      {/* bottom: timeline + control bar */}
      <div className="pc-bottom">
        {(canSeek || fromStart) && <Timeline programme={programme} />}
        <div className="pc-bar">
          <button
            className="pbtn"
            onClick={() => player.togglePlay()}
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause (Space)' : 'Play (Space)'}
          >
            <Icon name={playing ? 'pause' : 'play'} size={24} />
          </button>
          {couch && gameButton}
          {couch && subsButton}
          {couch && nextButton}
          {couch && aboutButton}
          {canSeek && !couch && (
            <button
              className="pbtn hide-xs"
              onClick={() => player.skip(-10)}
              aria-label="Back 10 seconds"
              title="Back 10 seconds (← in full screen; J goes back 30)"
            >
              <SkipIcon dir="back" seconds={10} />
            </button>
          )}
          {canSeek && !couch && (
            <button
              className="pbtn hide-xs"
              onClick={() => player.skip(30)}
              aria-label="Forward 30 seconds"
              title="Forward 30 seconds (L)"
            >
              <SkipIcon dir="forward" seconds={30} />
            </button>
          )}
          {!couch && nextButton}
          {!couch && <Volume muted={s.muted} volume={s.volume} />}
          {couch && tv && channelButtons}
          {s.live && s.timeshift && (
            <button
              className={'live-chip' + (s.atLive ? ' at' : '')}
              onClick={() => player.goLive()}
              disabled={s.atLive}
              title={s.atLive
                ? 'You are watching the live broadcast. Pause or drag the bar to rewind.'
                : 'You are behind the live broadcast by this much. Click to catch up to live.'}
            >
              <span className="dot" />
              {s.atLive ? 'LIVE' : <><Behind /><span className="hide-xs">&nbsp;· GO LIVE</span></>}
            </button>
          )}
          {s.live && !s.timeshift && (
            <span className="live-chip at" title={fromStart
              ? 'Live. Drag the bar to go back, as far as the start of the programme.'
              : "Live. This kind of stream can't be paused or rewound."}
            >
              <span className="dot" />
              LIVE
            </span>
          )}
          {item.kind === 'catchup' && (
            <button
              className="live-chip"
              onClick={() => player.goLive()}
              title="You are watching an earlier programme from the archive. Click for what is on this channel now."
            >
              <span className="dot" />
              GO LIVE
            </button>
          )}
          {!s.live && s.hasDuration && <span className="pc-time"><PlayClock /></span>}
          <span className="grow" />
          {couch && s.error && (
            <span className="pad-hints in-player" aria-hidden="true">
              {isLive && !s.busy.length && (
                <span className="pad-hint"><kbd className="pad-btn">▴ ▾</kbd>Channel</span>
              )}
              <span className="pad-hint"><PadKey button="A" />Select</span>
              <span className="pad-hint"><PadKey button="B" />Close</span>
            </span>
          )}
          {couch && !s.error && listOpen && (
            <span className="pad-hints in-player" aria-hidden="true">
              <span className="pad-hint"><PadKey button="A" />Choose</span>
              <span className="pad-hint"><PadKey button="B" />Close</span>
            </span>
          )}
          {couch && !s.error && !listOpen && onBar === 'seek' && (
            <span className="pad-hints in-player" aria-hidden="true">
              <span className="pad-hint"><kbd className="pad-btn">◂ ▸</kbd>Move</span>
              <span className="pad-hint"><kbd className="pad-btn">▾</kbd>Controls</span>
              <span className="pad-hint"><PadKey button="B" />Hide</span>
            </span>
          )}
          {couch && !s.error && !listOpen && onBar === 'buttons' && (
            <span className="pad-hints in-player" aria-hidden="true">
              <span className="pad-hint"><PadKey button="A" />Select</span>
              {tv && <span className="pad-hint"><kbd className="pad-btn">▾</kbd>Channels</span>}
              <span className="pad-hint"><PadKey button="B" />Hide</span>
            </span>
          )}
          {couch && !s.error && !listOpen && !onBar && (
            <span className="pad-hints in-player" aria-hidden="true">
              {isLive && s.atLive && canSeek && (
                <span className="pad-hint"><kbd className="pad-btn">◂</kbd>Back 10 s</span>
              )}
              {isLive && s.atLive
                ? <span className="pad-hint"><kbd className="pad-btn">▸</kbd>Channels</span>
                : canSeek && <span className="pad-hint"><kbd className="pad-btn">◂ ▸</kbd>Skip</span>}
              {isLive && <span className="pad-hint"><kbd className="pad-btn">▴ ▾</kbd>Channel</span>}
              {remote
                ? <span className="pad-hint"><PadKey button="A" />Controls</span>
                : (
                  <span className="pad-hint">
                    <PadKey button={keyboard ? 'Space' : 'Y'} />{playing ? 'Pause' : 'Play'}
                  </span>
                )}
              <span className="pad-hint"><PadKey button="X" />{tv ? 'Options' : 'Info'}</span>
              <span className="pad-hint">
                <PadKey button="B" />
                {smallMode(item) === 'dock' ? 'Guide' : 'Mini player'}
              </span>
              {!remote && !keyboard && <span className="pad-hint"><PadKey button="View" />Hold to close</span>}
            </span>
          )}
          {variant === 'full' && tv && !couch && channelButtons}
          {isLive && !couch && (
            <span className="hide-sm pc-group">
              <button
                className="pbtn"
                onClick={() => player.channelStep(-1)}
                aria-label="Previous channel"
                title="The channel above this one in the list you started from"
              >
                <Icon name="up" />
              </button>
              <button
                className="pbtn"
                onClick={() => player.channelStep(1)}
                aria-label="Next channel"
                title="The channel below this one in the list you started from"
              >
                <Icon name="down" />
              </button>
            </span>
          )}
          {canRecord && (
            s.recording
              ? (
                <button
                  className="pbtn rec on hide-xs"
                  onClick={() => void stopRecording()}
                  aria-label="Stop recording"
                  title="Stop recording. What was recorded so far is kept under Recordings."
                >
                  <Icon name="stop" />
                </button>
              )
              : (
                <button
                  className="pbtn rec hide-xs"
                  onClick={() => toggle('record')}
                  aria-label="Record"
                  title="Record this channel (R): choose how much. The server does the recording."
                >
                  <Icon name="record" />
                </button>
              )
          )}
          {!couch && gameButton}
          {!couch && aboutButton}
          {streams.length > 0 && (
            <button
              className={'pbtn' + (panel === 'version' ? ' on' : '')}
              onClick={() => toggle('version')}
              aria-label="Stream"
              title={`Stream: this channel has ${streams.length}. Change to another quality, a backup or another provider`}
            >
              <Icon name="streams" />
            </button>
          )}
          {!couch && subsButton}
          <button
            className={'pbtn' + (panel && !isSide(panel) && panel !== 'version' ? ' on' : '')}
            onClick={() => toggle('settings')}
            aria-label="Playback options"
            title="Playback options: picture quality, audio track, subtitles, channel stream, even volume, sleep timer, and details of the stream"
          >
            <Icon name="sliders" />
          </button>
          {isPhone() && (variant === 'full' || sideways)
            ? <FillButton />
            // (the guide's player is small, but has room for this one)
            : !couch && <PipButton className={variant === 'dock' && !isPhone() ? 'pbtn' : 'pbtn hide-sm'} />}
          {/* Full screen: not while a phone is held sideways (it already is), nor in the big player on
              an iPhone, which has no further full screen to go to */}
          {!held && !couch && (variant !== 'full' || fs || !!screenDoc.documentElement.requestFullscreen) && (
            <button
              className="pbtn"
              onClick={() => toggleFull(fs && variant === 'full' ? 'full' : 'dock', true)}
              aria-label={fs && variant === 'full' ? 'Exit full screen' : 'Full screen'}
              title={fs && variant === 'full' ? 'Exit full screen (F)' : 'Full screen (F)'}
            >
              <Icon name={fs && variant === 'full' ? 'exitfs' : 'fullscreen'} />
            </button>
          )}
        </div>
      </div>

      {panel && panel !== 'channels' && !isSide(panel) && (
        <PlayerPanel panel={panel} setPanel={setPanel} programmeDesc={programme?.desc} />
      )}
    </div>
  )
}

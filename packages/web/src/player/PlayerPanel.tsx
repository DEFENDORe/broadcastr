// The player's panel: quality, sound, subtitles, sleep timer, recording, and what is known about the stream.

import { endFollowers, unfollow } from '../app/together'
import { inStepWords, setNudge, setQuiet, useTogether } from '../app/togetherStore'
import { errMsg, fmtDuration, fmtTime } from '@broadcastr/core/lib/util'
import type { Channel } from '@broadcastr/core/types'
import { Icon } from '../ui/Icon'
import { useStore } from '../lib/store'
import { copyText } from '../lib/clipboard'
import { settingsStore, toast, useApp, useIsAdmin } from '../app/state'
import { codecName, channelName, rateName, CODEC_LABEL, type AudioFixInfo, type MediaDetails } from './mediaInfo'
import { player } from './controller'
import { backend } from '../backend'
import { askStreams, streamsOf, archiveStreamsOf } from './streams'
import { usePlayer, itemTitle } from './state'
import { useSleepLabel, sleepStore, endOption, sleepOff, sleepAtEnd, sleepIn } from './sleep'
import { useEvenness, canEven, EVENNESS, chooseEvenness } from './evenSound'
import { inWords } from './sleepClock'
import { canSpeed, setSpeed, speedName, useSpeed } from './speed'
import { SPEEDS } from './speedSums'
import { isPhone } from './fill'
import { setShape, SHAPES, useShape } from './shape'
import { delayName, SUB_STEP, useSubDelay } from './subTiming'
import type { Panel } from './Controls'
import { langOf } from '@broadcastr/core/lib/tracks'

function audioLine (fix: AudioFixInfo | null, m: MediaDetails | null): string {
  const out = [
    codecName(m?.audioCodec),
    channelName(m?.audioChannels),
    rateName(m?.audioRate),
  ].filter(Boolean).join(' · ')
  if (fix) {
    const from = [CODEC_LABEL[fix.codec], channelName(fix.channels)].filter(Boolean).join(' ')
    return fix.action === 'convert' ? `${from} → AAC stereo` : `${from} (played by the browser)`
  }
  return out || '–'
}

const QUALITIES: [string, string, string][] = [
  ['', 'Automatic', 'Your profile\'s setting'],
  ['original', 'Original', 'As the source sends it'],
  ['1080p', '1080p', 'Converted by the server'],
  ['720p', '720p', 'Converted by the server'],
  ['480p', '480p', 'Converted by the server'],
]

/** One panel for everything that isn't a transport control; slides up as a sheet on small players. */
export function PlayerPanel ({ panel, setPanel, programmeDesc }: {
  panel: Exclude<Panel, 'channels' | 'stats' | 'about'>
  setPanel: (p: Panel | null) => void
  programmeDesc?: string
}) {
  const admin = useIsAdmin()
  const p = usePlayer((x) => ({
    item: x.item,
    quality: x.quality,
    audioTracks: x.audioTracks,
    audioTrack: x.audioTrack,
    subtitles: x.subtitles,
    subtitle: x.subtitle,
    height: x.height,
    width: x.width,
    media: x.media,
    audio: x.audio,
    engine: x.engine,
    bitrate: x.bitrate,
    playMode: x.playMode,
    reason: x.reason,
    url: x.url,
    timeshift: x.timeshift,
    live: x.live,
    liveEdge: x.liveEdge,
    bufferStart: x.bufferStart,
  }))
  const item = p.item!
  const kind = item.kind
  const variants = usePlayer(streamsOf)
  const kept = usePlayer(archiveStreamsOf)
  const keptNow = item.kind === 'catchup' ? item.via ?? kept.find((v) => v.keepsFirst)?.id : undefined
  const sources = useApp((s) => s.sources)
  // (two called the same, from two providers: whose it is tells them apart)
  const from = (v: Channel) => [...variants, ...kept].some((x) => x.name === v.name && x.sourceId !== v.sourceId)
    ? sources.find((x) => x.id === v.sourceId)?.name : undefined
  // (a channel somebody renamed is called that in every stream: there what its provider calls each tells them apart)
  const called = (v: Channel, of: Channel[]) => (of.every((x) => x.name === v.name) ? v.given ?? v.name : v.name)
  const canQuality = (kind === 'live' || kind === 'movie' || kind === 'episode')
  const qLabel = QUALITIES.find(([q]) => q === p.quality)?.[1] ?? p.quality
  const back = <button className="sp-back" onClick={() => setPanel('settings')}>
    <Icon name="left" size={18} />
    Back
  </button>
  const close = () => setPanel(null)
  // (more lines than the film itself has aren't in it: 1080p isn't offered for a 720p film. While it is converted
  // its own size isn't known here, so then all are.)
  const own = p.playMode === 'transcode' ? 0 : p.height
  const qualities = QUALITIES.filter(([q]) => q === p.quality || !own || !(parseInt(q) > own))
  // Subtitles are off and somebody opens the list: to turn them on, in the language they read
  const wished = settingsStore.get().subLang || settingsStore.get().audioLang || navigator.language
  const mine = p.subtitles.findIndex((t) => !!t.lang && langOf(t.lang) === langOf(wished))
  const firstSub = p.subtitle >= 0 ? p.subtitle : Math.max(0, mine)
  const sleep = useSleepLabel()
  const even = useEvenness()
  const together = useTogether((t) => t)
  const rate = useSpeed()
  const shape = useShape(item)
  const delay = useSubDelay()
  const row = (label: string, value: string, to: Panel) => (
    <button className="sp-row" onClick={() => setPanel(to)}>
      <span>{label}</span>
      <span className="sp-val">{value}<Icon name="right" size={16} /></span>
    </button>
  )
  return (
    <div
      className="sp"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-nav-scope
      role="dialog"
      aria-label="Player settings"
    >
      <div className="sp-grab" onClick={close} />
      {panel === 'settings' && (
        <>
          <div className="sp-head">
            Settings
            <button className="pbtn small" tabIndex={-1} onClick={close} aria-label="Close">
              <Icon name="close" size={18} />
            </button>
          </div>
          {canQuality && row('Quality', p.quality ? qLabel : (p.height ? `Auto (${p.height}p)` : 'Auto'), 'quality')}
          {p.audioTracks.length > 1
            && row(
              'Audio',
              p.audioTracks.find((t) => t.index === p.audioTrack)?.label ?? `Track ${p.audioTrack + 1}`,
              'audio'
            )}
          {p.subtitles.length > 0
            && row('Subtitles', p.subtitle >= 0 ? p.subtitles[p.subtitle]?.label ?? 'On' : 'Off', 'subs')}
          {canSpeed(item) && row('Speed', speedName(rate), 'speed')}
          {!isPhone() && row('Picture', SHAPES.find(([x]) => x === shape)![1], 'shape')}
          {variants.length > 1
            && item.kind === 'live'
            && row('Stream', item.channel.name, 'version')}
          {kept.length > 1 && row('Stream', called(kept.find((v) => v.id === keptNow) ?? kept[0], kept), 'version')}
          {kind === 'live' && p.timeshift && row('Record', '', 'record')}
          {canEven() && row('Even volume', EVENNESS.find(([e]) => e === even)![1], 'even')}
          {together.with && row(`In step with ${together.with.name}`, inStepWords(together), 'together')}
          {!together.with && together.led.length > 0
            && row('In step with this device', together.led.join(', '), 'together')}
          {row('Sleep timer', sleep ?? 'Off', 'sleep')}
          {row('Stream info', p.height ? `${p.height}p` : '', 'info')}
        </>
      )}
      {panel === 'together' && (
        <>{back}
          {!together.with && together.led.length > 0
            ? (
              <>
                <p className="sp-note">
                  {together.led.join(', ')} {together.led.length > 1 ? 'show' : 'shows'} what this device shows, at
                  the same moment. Pause or skip on either, and both do.
                </p>
                <button className="sp-opt" onClick={() => { close(); endFollowers() }}>
                  <Icon name="stop" size={16} />
                  Stop {together.led.length > 1 ? 'them' : together.led[0]} keeping in step
                </button>
              </>
            )
            : (
              <>
                <p className="sp-note">
                  {together.with
                    ? `${together.with.name}: ${inStepWords(together)}. `
                    : 'Not in step with another device. '}
                  If the sound here comes a little after the sound there, as from a TV or a Bluetooth speaker, make
                  this device earlier until the two are one.
                </p>
                <button className="sp-opt" onClick={() => setNudge(together.nudge + 20)}>
                  <Icon name="plus" size={16} />Earlier here, by 20 ms
                </button>
                <button className="sp-opt" onClick={() => setNudge(together.nudge - 20)}>
                  <Icon name="minus" size={16} />Later here, by 20 ms
                </button>
                <button className={'sp-opt' + (together.nudge ? '' : ' on')} onClick={() => setNudge(0)}>
                  <Icon name="check" size={16} className="sp-check" />
                  {together.nudge
                    ? `Now ${Math.abs(together.nudge)} ms ${together.nudge > 0 ? 'earlier' : 'later'}: back to none`
                    : 'As it is told, neither earlier nor later'}
                </button>
                <button className={'sp-opt' + (together.quiet ? ' on' : '')} onClick={() => setQuiet(!together.quiet)}>
                  <Icon name="check" size={16} className="sp-check" />
                  No sound here while it keeps in step: the other device has it
                </button>
                {together.with && (
                  <button className="sp-opt" onClick={() => { close(); unfollow() }}>
                    <Icon name="stop" size={16} />Stop keeping in step
                  </button>
                )}
              </>
            )}
        </>
      )}
      {panel === 'quality' && (
        <>{back}
          {qualities.map(([q, label, hint]) => (
            <button
              key={q}
              data-nav-default={p.quality === q || undefined}
              className={'sp-opt' + (p.quality === q ? ' on' : '')}
              onClick={() => { close(); if (q !== p.quality) player.setQuality(q) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow">{label}</span>
              <span className="sp-hint">{hint}</span>
            </button>
          ))}
        </>
      )}
      {panel === 'audio' && (
        <>{back}
          {p.audioTracks.map((t) => (
            <button
              key={t.index}
              data-nav-default={p.audioTrack === t.index || undefined}
              className={'sp-opt' + (p.audioTrack === t.index ? ' on' : '')}
              onClick={() => { close(); if (t.index !== p.audioTrack) player.setAudioTrack(t.index) }}
            >
              <Icon name="check" size={16} className="sp-check" /><span className="grow">{t.label}</span>
            </button>
          ))}
        </>
      )}
      {panel === 'speed' && (
        <>{back}
          {SPEEDS.map((x) => (
            <button
              key={x}
              data-nav-default={rate === x || undefined}
              className={'sp-opt' + (rate === x ? ' on' : '')}
              onClick={() => { close(); setSpeed(x) }}
            >
              <Icon name="check" size={16} className="sp-check" /><span className="grow">{speedName(x)}</span>
            </button>
          ))}
        </>
      )}
      {panel === 'shape' && (
        <>{back}
          {SHAPES.map(([x, label, hint]) => (
            <button
              key={label}
              data-nav-default={shape === x || undefined}
              className={'sp-opt' + (shape === x ? ' on' : '')}
              onClick={() => { close(); setShape(item, x) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow">{label}</span>
              <span className="sp-hint">{hint}</span>
            </button>
          ))}
          <p className="sp-note">
            {kind === 'live' || kind === 'catchup' || kind === 'recording' ? 'Kept for this channel, on this device.'
              : 'Kept for this title, on this device.'}
          </p>
        </>
      )}
      {panel === 'subTiming' && (
        <>
          <button className="sp-back" onClick={() => setPanel('subs')}><Icon name="left" size={18} />Back</button>
          <p className="sp-note">
            When the words come before or after they are spoken. Now: <b>{delayName(delay).toLowerCase()}</b>.
          </p>
          <button className="sp-opt" data-nav-default onClick={() => player.subs.setSubDelay(delay + SUB_STEP)}>
            <Icon name="plus" size={16} />Later, by a quarter of a second
          </button>
          <button className="sp-opt" onClick={() => player.subs.setSubDelay(delay - SUB_STEP)}>
            <Icon name="minus" size={16} />Earlier, by a quarter of a second
          </button>
          <button className={'sp-opt' + (delay ? '' : ' on')} onClick={() => player.subs.setSubDelay(0)}>
            <Icon name="check" size={16} className="sp-check" />As in the file
          </button>
        </>
      )}
      {panel === 'subs' && (
        <>{back}
          {/* (what is drawn into the picture can't be moved, and a channel's captions come as they are spoken) */}
          {p.subtitle >= 0 && !p.subtitles[p.subtitle]?.burn && !p.subtitles[p.subtitle]?.live
            && row('Timing', delayName(delay), 'subTiming')}
          <button
            className={'sp-opt' + (p.subtitle < 0 ? ' on' : '')}
            onClick={() => { close(); player.setSubtitle(-1) }}
          >
            <Icon name="check" size={16} className="sp-check" />
            <span className="grow">Off</span>
          </button>
          {p.subtitles.map((t, i) => (
            <button
              key={i}
              data-nav-default={i === firstSub || undefined}
              className={'sp-opt' + (p.subtitle === i ? ' on' : '')}
              onClick={() => { close(); player.setSubtitle(i) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow">{t.label}</span>
              {t.burn && <span className="sp-hint" title="These subtitles are pictures: the film is converted to show them">drawn in</span>}
            </button>
          ))}
        </>
      )}
      {panel === 'version' && kind === 'live' && (
        <>{panelBackOrHead(setPanel, 'Stream')}
          {variants.map((v) => (
            <button
              key={v.id}
              data-nav-default={v.id === item.channel.id || undefined}
              className={'sp-opt' + (v.id === item.channel.id ? ' on' : '')}
              onClick={() => { close(); if (v.id !== item.channel.id) player.playVariant(v) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow sp-name">{called(v, variants)}</span>
              {from(v) && <span className="sp-hint">{from(v)}</span>}
            </button>
          ))}
          {admin && variants.length > 1 && item.channel.id !== variants[0].id && (
            <button
              className="sp-opt"
              title="This stream plays whenever anybody picks this channel. Change it in Settings → IPTV Manager."
              onClick={() => {
                close()
                const { id } = item.channel
                backend.setChannels(variants.map((v) => v.id), { first: id }).then(() => {
                  void askStreams()
                  toast('This is the channel’s default stream from now on. Change it in Settings → IPTV Manager.')
                }, (e) => toast(errMsg(e), 'error'))
              }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow">Make this the default stream</span>
            </button>
          )}
        </>
      )}
      {panel === 'version' && kind === 'catchup' && (
        <>{panelBackOrHead(setPanel, 'Stream')}
          {kept.map((v) => (
            <button
              key={v.id}
              data-nav-default={v.id === keptNow || undefined}
              className={'sp-opt' + (v.id === keptNow ? ' on' : '')}
              title={`Play this programme from ${v.name}’s archive, from where it is now`}
              onClick={() => { close(); player.playArchiveFrom(v) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow sp-name">{called(v, kept)}</span>
              <span className="sp-hint">
                {[from(v), `${v.keeps} day${v.keeps === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
        </>
      )}
      {panel === 'record' && (
        <>{panelBackOrHead(setPanel, 'Record')}
          <button
            title="Record from this moment until the programme ends"
            className="sp-opt"
            onClick={() => { close(); void player.recorder.start({}) }}
          >
            <Icon name="record" size={16} />
            <span className="grow">This programme, from now</span>
          </button>
          <button
            title="Include the part already shown, as far back as the channel has been open on the server"
            className="sp-opt"
            onClick={() => { close(); void player.recorder.start({ fromProgrammeStart: true }) }}
          >
            <Icon name="catchup" size={16} />
            <span className="grow">This programme, from the start</span>
            <span className="sp-hint">if it's in the rewind buffer</span>
          </button>
          <button className="sp-opt" onClick={() => { close(); void player.recorder.start({ minutes: 30 }) }}>
            <Icon name="clock" size={16} />
            <span className="grow">The next 30 minutes</span>
          </button>
          <button className="sp-opt" onClick={() => { close(); void player.recorder.start({ minutes: 120 }) }}>
            <Icon name="clock" size={16} />
            <span className="grow">The next 2 hours</span>
          </button>
        </>
      )}
      {panel === 'even' && (
        <>{back}
          {EVENNESS.map(([e, label, hint]) => (
            <button
              key={e}
              data-nav-default={e === even || undefined}
              className={'sp-opt' + (e === even ? ' on' : '')}
              onClick={() => { close(); chooseEvenness(e) }}
            >
              <Icon name="check" size={16} className="sp-check" />
              <span className="grow">{label}</span>
              <span className="sp-hint">{hint}</span>
            </button>
          ))}
        </>
      )}
      {panel === 'sleep' && <>{back}<SleepChoices close={close} /></>}
      {panel === 'info' && (
        <>{back}
          <dl className="sp-info">
            <dt>Video</dt>
            <dd>
              {[
                codecName(p.media?.videoCodec),
                p.width ? `${p.width}×${p.height}` : '',
                p.media?.fps ? `${p.media.fps} fps` : '',
              ].filter(Boolean).join(' · ')
                || '–'}
            </dd>
            <dt>Audio</dt><dd>{audioLine(p.audio, p.media)}</dd>
            {p.bitrate > 0 && <><dt>Bitrate</dt><dd>{(p.bitrate * 8 / 1e6).toFixed(1)} Mbit/s</dd></>}
            {p.timeshift && p.live && (
              <><dt>Rewind</dt><dd>{fmtDuration((p.liveEdge - p.bufferStart) / 1000)} available</dd></>
            )}
            {p.playMode && (
              <>
                <dt>Delivery</dt>
                <dd>
                  {({
                    tuner: 'Live from the server (shared connection)',
                    direct: 'Direct play',
                    remux: 'Repackaged by the server',
                    transcode: 'Converted by the server',
                    proxy: 'Through the server',
                  } as Record<string, string>)[p.playMode]
                    ?? p.playMode}
                  {p.reason ? ` · ${p.reason}` : ''}
                </dd>
              </>
            )}
            <dt>Player</dt><dd>{p.engine || '–'}</dd>
          </dl>
          {programmeDesc && <p className="sp-desc">{programmeDesc}</p>}
          {p.url && <StreamLink url={p.url} title={itemTitle(item)} />}
        </>
      )}
    </div>
  )
}

const SLEEP_MINUTES = [15, 30, 45, 60, 90, 120]

/** When to stop playing by itself. (Not ticked: a time that was chosen has been counting down since.) */
function SleepChoices ({ close }: { close: () => void }) {
  const timer = useStore(sleepStore, (s) => s.timer)
  const end = endOption()
  const option = (label: string, on: boolean, run: () => void, hint?: string) => (
    <button
      key={label} data-nav-default={on || undefined}
      className={'sp-opt' + (on ? ' on' : '')} onClick={() => { close(); run() }}
    >
      <Icon name="check" size={16} className="sp-check" />
      <span className="grow">{label}</span>
      {hint && <span className="sp-hint">{hint}</span>}
    </button>
  )
  return (
    <>
      {option('Off', !timer, sleepOff)}
      {end && option(end, !!timer?.end, sleepAtEnd)}
      {SLEEP_MINUTES.map((m) =>
        option(inWords(m * 60_000), false, () => sleepIn(m), `until ${fmtTime(Date.now() + m * 60_000)}`))}
    </>
  )
}

const panelBackOrHead = (setPanel: (p: Panel | null) => void, title: string) => (
  <div className="sp-head">
    {title}
    <button className="pbtn small" tabIndex={-1} onClick={() => setPanel(null)} aria-label="Close">
      <Icon name="close" size={18} />
    </button>
  </div>
)

/** The stream's own address, for playing it in VLC or another app */
function StreamLink ({ url, title }: { url: string, title: string }) {
  const copy = async () => {
    if (!await copyText(url)) { toast('Could not copy. Select the link and copy it by hand.', 'error'); return }
    toast('Stream link copied. In VLC: Media → Open Network Stream, then paste.')
  }
  const playlist = () => {
    const name = title.replace(/[\r\n]+/g, ' ')
    const blob = new Blob([`#EXTM3U\n#EXTINF:-1,${name}\n${url}\n`], { type: 'audio/x-mpegurl' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = (name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 60) || 'stream') + '.m3u'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  return (
    <div className="sp-link">
      <div className="sp-link-head">Watch in another player</div>
      <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Stream link" />
      <div className="row">
        <button
          title="Copy an address that plays this in VLC or another player"
          className="btn small ghost"
          onClick={copy}
        >
          <Icon name="copy" size={14} />
          Copy link
        </button>
        <button
          title="Download a small playlist file that opens this in VLC"
          className="btn small ghost"
          onClick={playlist}
        >
          <Icon name="download" size={14} />
          VLC playlist
        </button>
      </div>
      <small className="muted">
        {'Goes through your broadcastr server and is tied to your profile, so keep it private. Live channels share the server\'s connection.'}
      </small>
    </div>
  )
}

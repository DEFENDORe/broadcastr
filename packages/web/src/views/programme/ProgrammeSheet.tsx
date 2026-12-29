// What can be done with a programme, for a controller: a panel from the right, with the programme at
// the top and one line for each thing to do, so the guide stays in sight beside it and up and down
// are all it takes. (With a mouse it is the pop-up and the card: ProgrammeCard.tsx.)

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Channel } from '@broadcastr/core/types'
import type { Block } from '../../guide/blocks'
import { toast, useApp, useIsAdmin } from '../../app/state'
import { navStore, closeDialog, openDialog, openTitle } from '../../app/nav'
import { versionIds } from '../../player/channelGuide'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { PlayingTag } from '../../ui/PlayingMark'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { GameBadge } from './ProgrammeActions'
import { detailsName, ProgrammeDetails, useGameOf } from './Details'
import {
  OnTvCast, OnTvCastWaiting, OnTvFacts, OnTvFactsWaiting, OnTvPoster, OnTvPosterWaiting, useOnTvKnown,
} from './OnTv'
import { moveFavourite, useLock, useProgramme, useSeriesRule, whenIs } from './useProgramme'
import { player } from '../../player/controller'
import { usePlayer } from '../../player/state'
import { ask } from '../../ui/ask'
import { PadKey } from '../../ui/ButtonHints'
import { CloseX } from '../../ui/CloseX'

const say = (e: unknown) => toast(errMsg(e), 'error')

/** One thing to do. `on`: it is set already, and choosing it again undoes it. */
function Line ({ icon, name, hint, on, main, run }: {
  icon: string
  name: string
  hint?: string
  on?: boolean
  main?: boolean
  run: () => unknown
}) {
  // A press while the last one is still being seen to is the same wish, not another: OK pressed twice on
  // "Record series" made two rules. (Not a dead button: the highlight would leave it.)
  const busy = useRef(false)
  const press = () => {
    if (busy.current) return
    busy.current = true
    void Promise.resolve().then(run).catch(say).then(() => { busy.current = false })
  }
  return (
    <button
      className={'sheet-line' + (on ? ' on' : '') + (main ? ' main' : '')}
      data-nav
      data-line={name}
      aria-pressed={on}
      data-nav-default={main || undefined}
      onClick={press}
    >
      <span className="sheet-icon"><Icon name={icon} size={20} filled={icon === 'star' && on} /></span>
      <span className="sheet-text"><b>{name}</b>{hint && <small>{hint}</small>}</span>
      {on && <span className="sheet-on"><Icon name="check" size={18} /></span>}
    </button>
  )
}
const Lines = ({ title, children }: { title: string, children: ReactNode }) => (
  <section className="sheet-lines"><h3>{title}</h3>{children}</section>
)

/** The line that was last pressed, and for which channel: until the panel is open again */
const lastLine = { of: '', name: '' }

export function ProgrammeSheet ({ ch, block, lineup, favIds, over }: {
  ch: Channel
  block: Block | null
  lineup: Channel[]
  favIds: string[] | null
  /** It is about what plays full screen behind it: this opens the stream's own details there */
  over?: () => void
}) {
  const [locked, toggleLock] = useLock(ch)
  const recording = usePlayer((s) => (over ? s.recording : null))
  const a = useProgramme({ ch, block, lineup, onDone: closeDialog })
  const { p, live, past, archive, state, here, behind } = a
  const admin = useIsAdmin()
  const pinSet = useApp((s) => !!s.server?.parentalPin)
  const { rule, stop: stopSeries } = useSeriesRule(ch, p?.title)
  const lines = useRef<HTMLDivElement>(null)
  // In at once on the first thing to do, so the highlight travels here with the panel
  // (back from what one of its lines opened, a dialog that took its place: on that line)
  useEffect(() => {
    const all = [...lines.current?.querySelectorAll('button') ?? []]
    const was = lastLine.of === ch.id ? all.find((b) => b.dataset.line === lastLine.name) : undefined
    lastLine.of = ''
    const to = was ?? all[0]
    to?.focus({ preventScroll: !was })
    // (closed for good, rather than for a dialog in its place: the next time begins at the top)
    return () => { if (!navStore.get().dialog) lastLine.of = '' }
  }, [])

  const through = live && block ? Math.min(100, (a.now - block.start) / (block.stop - block.start) * 100) : null
  const place = favIds ? favIds.indexOf(ch.id) : -1
  const known = useOnTvKnown(p, true)
  const about = known ?? null
  /** TMDB is being asked: its room is kept meanwhile */
  const asking = known === undefined
  const game = useGameOf(ch.epgKey, p?.start)
  const more = p ? detailsName(game, about) : null
  const [details, setDetails] = useState(false)
  const shift = (by: -1 | 1) => moveFavourite(favIds!, ch.id, by)

  // Over the picture it comes first: what is on is being watched already, and keeping it is what is left to want
  const stopRecording = async () => {
    if (await ask('Stop recording? What was recorded so far is kept.', 'Stop recording', 'danger')) player.recorder.stop()
  }
  const recordIt = !p ? null
    : past ? archive && (
      <Line
        icon="record"
        name="Record"
        on={state.record}
        hint={state.record ? 'It is saved when nobody needs the stream' : "Saved from your provider's archive"}
        run={a.record}
      />
    )
    : live && (recording
      ? (
        <Line icon="stop" name="Stop recording" hint={`It would go on until ${fmtTime(recording.until)}`}
          run={stopRecording} />
      )
      : (
        <Line icon="record" name={a.recordingHere ? 'Recording now' : 'Record'} on={a.recordingHere}
          hint={a.recordingHere ? 'Stop it under Recordings' : `Until ${fmtTime(block!.stop)}, on the server`}
          run={a.recordingHere ? a.showRecording : a.recordNow} />
      ))

  return (
    <div className="dialog-backdrop sheet-back" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="sheet" role="dialog" aria-label={p?.title ?? ch.name} data-nav-scope>
        <CloseX onClose={closeDialog} />
        <header className={'sheet-head' + (about?.poster || asking ? ' with-poster' : '')}>
          {asking
            ? <OnTvPosterWaiting className="sheet-poster" />
            : <OnTvPoster about={about} className="sheet-poster" />}
          <div className="sheet-ch">
            <Logo src={ch.logo} name={ch.name} />
            <span>{ch.num !== undefined ? ch.num + ' · ' : ''}{ch.name}</span>
          </div>
          <h2>{p?.title ?? 'No programme information'}</h2>
          {block && p && (
            <div className="sheet-when">
              {live && <span className="sheet-live">LIVE</span>}
              {a.onNow && <PlayingTag device={a.onNow.device} />}
              <span>{[whenIs(block, a.now), p.ep, p.cat].filter(Boolean).join(' · ')}</span>
            </div>
          )}
          {through !== null && p && <div className="sheet-bar"><div style={{ width: through + '%' }} /></div>}
          <GameBadge epgKey={ch.epgKey} start={p?.start} />
          {p?.sub && <div className="sheet-sub">{p.sub}</div>}
          {asking ? <OnTvFactsWaiting /> : <OnTvFacts about={about} />}
          {(p?.desc || about?.overview) && <p>{p?.desc || about?.overview}</p>}
          {asking ? <OnTvCastWaiting /> : <OnTvCast about={about} />}
        </header>
        <div
          className="sheet-body" ref={lines} data-nav-lines
          onClickCapture={(e) => {
            const name = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')?.dataset.line
            if (name) { lastLine.of = ch.id; lastLine.name = name }
          }}
        >
          <Lines title="This programme">
            {/* (what is being watched right now: to its picture, not from the start again) */}
            {over && recordIt}
            {here && !over && (
              <Line
                main
                icon="fullscreen"
                name="Full screen"
                hint="It is playing now"
                run={a.showPicture}
              />
            )}
            {(live || !p) && (!here || behind) && (
              <Line
                main={!here}
                icon={behind || a.playing ? 'live' : 'play'}
                name={behind || a.playing ? 'Go live' : 'Watch'}
                run={a.watch}
              />
            )}
            {more && (
              <Line
                icon={game ? 'trophy' : 'info'}
                name={more}
                hint={game ? 'The score and the numbers' : 'What TMDB knows of it'}
                run={() => setDetails(true)}
              />
            )}
            {about?.here && (
              <Line
                icon="library"
                name={about.kind === 'movie' ? 'In your movies' : 'In your series'}
                hint="Open its page"
                run={() => openTitle(about.kind, about.here!)}
              />
            )}
            {archive && (live || past) && !a.fromArchive && (
              <Line
                main={past && !here}
                icon="catchup"
                name={past ? 'Watch' : 'Watch from the start'}
                hint="From your provider's archive"
                run={a.fromStart}
              />
            )}
            {!over && recordIt}
            {!live && !past && p && (
              <>
                <Line
                  icon="bell"
                  name="Remind me"
                  on={state.remind}
                  hint={state.remind ? 'You will be told when it starts' : 'When it is about to start'}
                  run={a.remind}
                />
                <Line
                  icon="record"
                  name="Record"
                  on={state.record}
                  hint={state.record ? 'It will be recorded' : 'The server does it by itself'}
                  run={a.record}
                />
              </>
            )}
            {!past && p && (
              <Line
                icon="series"
                name="Record series"
                on={!!rule}
                hint={rule ? 'Every new episode is recorded' : 'Every new episode on this channel'}
                run={rule ? stopSeries : a.recordSeries}
              />
            )}
            {!live && p && <Line main={past && !archive} icon="live" name="Watch this channel now" run={a.watch} />}
            {over && (
              <Line
                icon="signal" name="Stream details" hint="The picture and sound, and how they get here"
                run={() => { closeDialog(); over() }}
              />
            )}
          </Lines>
          <Lines title={ch.name}>
            <Line
              icon="star"
              name="Favourite"
              on={state.fav}
              hint={state.fav ? 'In your Favourites' : 'Keep it at the top of the groups'}
              run={a.favourite}
            />
            <Line
              icon="clock"
              name="Record by time"
              hint="From one time to another, whatever is on"
              run={() => openDialog({ kind: 'byTime', channel: ch })}
            />
            {place > 0 && <Line icon="up" name="Move up in Favourites" run={() => shift(-1)} />}
            {place >= 0 && place < favIds!.length - 1 && (
              <Line icon="down" name="Move down in Favourites" run={() => shift(1)} />
            )}
            {admin && (
              <Line
                icon="folder"
                name="Groups"
                hint="The custom groups this channel is in"
                run={() => openDialog({ kind: 'putInGroups', of: 'live', ids: versionIds(ch), name: ch.name })}
              />
            )}
            {admin && (
              <Line
                icon="link"
                name="Guide match"
                hint="Choose where its programmes come from"
                run={() => openDialog({ kind: 'guideMatch' })}
              />
            )}
            {admin && (
              <Line
                icon={locked ? 'lock' : 'unlock'}
                name="Lock"
                on={locked}
                hint={locked ? 'It asks for the parental PIN'
                  : pinSet ? 'Ask for the parental PIN to watch'
                  : 'Needs a parental PIN: see Settings'}
                run={toggleLock}
              />
            )}
            {admin && (
              <Line
                icon="hide"
                name="Hide channel"
                on={state.hidden}
                hint={state.hidden ? 'Choose again to bring it back' : 'Take it out of the guide, for everybody'}
                run={a.hide}
              />
            )}
          </Lines>
        </div>
        <div className="pad-hints" aria-hidden="true">
          <span className="pad-hint"><PadKey button="A" />Choose</span>
          <span className="pad-hint"><PadKey button="B" />Close</span>
        </div>
      </div>
      {details && p && (
        <ProgrammeDetails epgKey={ch.epgKey} p={p} about={about} onClose={() => setDetails(false)} />
      )}
    </div>
  )
}

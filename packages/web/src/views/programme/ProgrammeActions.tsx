// What can be done with a programme, in one line beside the player in Live TV: the thing most likely wanted as a
// button, a few quiet ones after it, and "More", which has everything (ProgrammeCard.tsx).

import type { ReactNode } from 'react'
import type { Channel } from '@broadcastr/core/types'
import type { Block } from '../../guide/blocks'
import { useSports, useHidden, gameById, scoreLine } from '../../sports/store'
import { Icon } from '../../ui/Icon'
import { openProgramme } from './store'
import { useProgramme } from './useProgramme'

/** One of the quiet ones. Without words (`children`), its sign says enough and `tip` says the rest. */
function Quiet ({ icon, tip, on, run, children }: {
  icon: string
  tip: string
  /** It is set, and choosing it undoes it */
  on?: boolean
  run: () => unknown
  children?: ReactNode
}) {
  return (
    <button
      className={'act' + (on ? ' on' : '') + (children ? '' : ' bare')}
      title={tip}
      aria-label={children ? undefined : tip}
      aria-pressed={on}
      onClick={() => void run()}
    >
      <Icon name={icon} size={18} filled={icon === 'star' && on} />
      {children && <span>{children}</span>}
    </button>
  )
}

export function ProgrammeActions ({ ch, block, lineup, favIds }: {
  ch: Channel
  block: Block | null
  lineup: Channel[]
  favIds: string[] | null
}) {
  const a = useProgramme({ ch, block, lineup })
  const { p, live, past, archive, state, here } = a
  const main = (icon: string, words: string, tip: string, run: () => void) => (
    <button className="btn" onClick={run} title={tip}><Icon name={icon} size={16} />{words}</button>
  )

  return (
    <div className="prog-actions">
      {here ? main('fullscreen', 'Full screen', 'Show the picture full screen (F)', a.showPicture)
        : live || !p ? (a.playing
          ? main('live', 'Go live', 'Skip ahead to what is on right now', a.watch)
          : main('play', 'Watch', `Play ${ch.name} now`, a.watch))
        : past && archive ? main(
          'catchup', 'Watch', "This has already been shown. Play it from your provider's archive (catch-up).", a.fromStart
        )
        : null}
      {a.behind && <Quiet icon="live" tip="Skip ahead to what is on right now" run={a.watch}>Go live</Quiet>}
      {live && archive && !a.fromArchive && (
        <Quiet
          icon="catchup"
          tip="Play this programme from its beginning, from your provider's archive (catch-up)"
          run={a.fromStart}
        >
          From the start
        </Quiet>
      )}
      {past && p && !archive && !here && (
        <span className="muted small">
          Already aired{ch.archiveDays || ch.catchup ? ' (outside the archive window)' : ''}
        </span>
      )}
      {!live && !past && p && (
        <Quiet
          icon="bell"
          on={state.remind}
          tip={state.remind
            ? 'You will be told when this is about to start. Click to cancel the reminder.'
            : 'Tell me when this programme is about to start'}
          run={a.remind}
        >
          {state.remind ? 'Reminder set' : 'Remind me'}
        </Quiet>
      )}
      {live && p && a.recordingHere && (
        <Quiet
          icon="record"
          on
          tip="The server is recording this. Go to Recordings to stop it, or to record for longer."
          run={a.showRecording}
        >
          Recording
        </Quiet>
      )}
      {live && p && !a.recordingHere && (
        <Quiet
          icon="record"
          tip="Record this programme until it ends. The server does the recording, so it carries on if you change channel or close the app. Find it under Recordings."
          run={a.recordNow}
        >
          Record
        </Quiet>
      )}
      {!live && p && (!past || archive) && (
        <Quiet
          icon="record"
          on={state.record}
          tip={past
            ? (state.record
              ? "The server is saving this from your provider's archive, or is about to. Click to cancel."
              : "Save this from your provider's archive (catch-up) with your recordings. The server does it when nobody needs the stream.")
            : (state.record
              ? 'The server will record this when it airs. Click to cancel.'
              : 'Record this when it airs. The server does it by itself: the app does not need to be open.')}
          run={a.record}
        >
          {state.record ? (past ? 'Will be saved' : 'Will record') : 'Record'}
        </Quiet>
      )}
      <Quiet
        icon="star"
        on={state.fav}
        tip={state.fav ? 'In your Favourites. Click to take it out.' : 'Add this channel to your Favourites'}
        run={a.favourite}
      />
      <button
        className="act bare"
        title="More: record the series, guide match, hide or lock the channel"
        aria-label="More"
        aria-haspopup="dialog"
        onClick={(e) => {
          const { left, bottom } = e.currentTarget.getBoundingClientRect()
          openProgramme(ch, block, lineup, favIds, { left, top: bottom + 6 })
        }}
      >
        <Icon name="more" size={20} />
      </button>
    </div>
  )
}

/** Score badge for a programme matched to a game. */
export function GameBadge ({ epgKey, start }: { epgKey?: string, start?: number }) {
  const id = useSports((s) => (epgKey && start !== undefined ? s.progGame.get(`${epgKey}|${start}`) : undefined))
  const hidden = useHidden()
  useSports((s) => s.updated)
  const g = id ? gameById(id) : undefined
  if (!g) return null
  return (
    <span
      className={'game-badge ' + g.state}
      title={g.state === 'in' ? 'This programme is a game that is on now (hide scores on the Sports page)'
        : g.state === 'post' ? 'This programme is a game that has finished'
        : 'This programme is a game on the sports schedule'}
    >
      {scoreLine(g, hidden(g))}
    </span>
  )
}

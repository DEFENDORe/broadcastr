// One game on the Sports page: who plays, how it stands, and where to watch, replay, record or be reminded of it.

import { memo, useCallback, useMemo, useRef, useState, type Ref } from 'react'
import type { Game, Team } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { teamKey } from '@broadcastr/core/sports/teams'
import { COUNTRY_NAMES } from '@broadcastr/core/lib/region'
import { fmtTime } from '@broadcastr/core/lib/util'
import { useSettings } from '../../app/state'
import { userCountry } from '../../lib/region'
import { player } from '../../player/controller'
import { statusOf } from '../../sports/spoilers'
import { scoreLine } from '../../sports/store'
import { Icon } from '../../ui/Icon'
import { TeamLogo } from '../../ui/Logo'
import { book, useBooked } from './booking'
import { GameStatsDialog } from './GameStats'
import { ShownAgain } from './ShownAgain'
import { StreamMenu, useRanked } from './StreamMenu'

const TeamRow = ({ t, show, lead, fighter, mine }: {
  t: Team, show: boolean, lead: boolean, fighter?: boolean, mine?: boolean
}) => (
  <div className={'team' + (lead ? ' lead' : '') + (fighter ? ' fighter' : '')}>
    <TeamLogo team={t} />
    <span className="team-name">{t.name}</span>
    {mine && <Icon name="star" size={13} className="team-mine" />}
    {t.record && <span className="muted small">{t.record}</span>}
    <span className="grow" />
    {show && !fighter && <span className="team-score">{t.score ?? ''}</span>}
    {show && fighter && t.winner && <span className="win-tag">W</span>}
  </div>
)

function FightList ({ g, hidden }: { g: Game, hidden: boolean }) {
  const [open, setOpen] = useState(g.state === 'in')
  const fights = g.fights!.slice(1)
  if (!fights.length) return null
  return (
    <div className="fight-list">
      <button className="link-btn small" onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide' : 'Show'} the other {fights.length} fights
      </button>
      {open && fights.map((f) => {
        const show = f.state === 'post' && !hidden
        return (
          <div key={f.id} className={'fight ' + f.state}>
            <span className={show && f.a.winner ? 'won' : ''}>{f.a.name}</span>
            <span className="muted">vs</span>
            <span className={show && f.b.winner ? 'won' : ''}>{f.b.name}</span>
            <span className="grow" />
            <span className="muted small">
              {f.state === 'in' ? <span className="live-tag">LIVE</span>
                : f.state === 'post' ? (hidden ? 'Done' : f.detail)
                : f.weightClass ?? ''}
            </span>
          </div>
        )
      })}
    </div>
  )
}

type Pick = 'watch' | 'remind' | 'record'

export const GameCard = memo(function GameCard ({ g, opts: rawOpts, hidden }: {
  g: Game
  opts: WatchOption[]
  hidden: boolean
}) {
  // (a channel that shows it again is another thing than one that has it in the archive, or had it)
  const [plain, reruns] = useMemo(() => [rawOpts.filter((o) => !o.rerun), rawOpts.filter((o) => o.rerun)], [rawOpts])
  const opts = useRanked(plain)
  // Nothing to say but when it is shown again: that line is the only one
  const alone = g.state === 'post' && opts.length === 0 && reruns.length > 0
  const mine = useSettings((s) => s.sportsTeams)
  const starred = (t: Team) => !g.fights && mine.includes(teamKey(g.league, t.id))
  const booked = useBooked(g, opts)
  const country = userCountry()
  // Watch, Remind and Record each choose a stream in a menu of its own: a card is the game, not a list
  const [menu, setMenu] = useState<Pick | null>(null)
  const buttons = {
    watch: useRef<HTMLButtonElement>(null),
    remind: useRef<HTMLButtonElement>(null),
    record: useRef<HTMLButtonElement>(null),
  }
  // The game's details (who scored, shots, players), for a game that has started; not for fight cards
  const [details, setDetails] = useState(false)
  const detailsButton = useRef<HTMLButtonElement>(null)
  const closeDetails = useCallback(() => {
    setDetails(false)
    detailsButton.current?.focus({ preventScroll: true })
  }, [])
  const show = g.state !== 'pre' && !hidden
  const card = !!g.fights
  const main = g.fights?.[0]
  const hs = Number(g.home.score), as = Number(g.away.score)
  const title = card ? g.title! : `${g.away.name} at ${g.home.name}`
  const short = card ? g.title! : `${g.away.short} @ ${g.home.short}`
  const watch = (o: WatchOption) => {
    const { channel, replay } = o
    player.play(
      replay
        ? {
          kind: 'catchup',
          channel,
          programme: { epgKey: channel.epgKey ?? '', start: replay.start, stop: replay.stop, title: short },
          from: replay.from,
          game: g.id,
        }
        : { kind: 'live', channel },
      { lineup: opts.map((x) => x.channel), mode: 'dock' }
    )
    document.querySelector('.sports-view .page')?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const pick = (kind: Pick, o: WatchOption) => kind === 'watch' ? watch(o) : book(kind, o, g, short)
  // One stream: nothing to choose
  const open = (kind: Pick) => opts.length === 1 ? pick(kind, opts[0]) : setMenu(kind)
  const closeMenu = () => {
    const was = menu
    setMenu(null)
    if (was) buttons[was].current?.focus({ preventScroll: true })
  }
  const firstHere = opts.some((o) => o.local) ? ` · ${COUNTRY_NAMES[country] ?? country} first` : ''
  const on = (set: Set<string>) => opts.filter((o) => set.has(o.channel.id)).map((o) => o.channel.name).join(', ')
  const reminded = on(booked.remind), recorded = on(booked.record)
  const later = g.state === 'pre'
  // Over, and to be had from the provider's archive on these channels
  const replay = !!opts[0]?.replay
  const many = `${opts.length} ${replay ? 'channels' : 'streams'}${firstHere}`
  const where = opts.length === 1 ? `, on ${opts[0].channel.name}` : ': choose the channel'
  return (
    <div className={'game ' + g.state}>
      <div className="game-top">
        <span className="tag">{g.leagueName}</span>
        {g.state === 'in' ? <span className="live-tag">LIVE</span> : null}
        <span className="game-status">
          {g.state === 'pre' ? `${new Date(g.start).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(g.start)}`
            : statusOf(g, hidden)}
        </span>
      </div>
      {card && main ? (
        <>
          <div className="card-title">{g.title}</div>
          <div className="muted small">
            Main event
            {main.weightClass ? ' · ' + main.weightClass : ''}
            {main.state === 'in' ? ' · LIVE' : ''}
          </div>
          <TeamRow
            t={main.a}
            show={main.state === 'post' && !hidden}
            lead={main.state === 'post' && !hidden && !!main.a.winner}
            fighter
          />
          <TeamRow
            t={main.b}
            show={main.state === 'post' && !hidden}
            lead={main.state === 'post' && !hidden && !!main.b.winner}
            fighter
          />
        </>
      ) : (
        <>
          <TeamRow t={g.away} mine={starred(g.away)} show={show} lead={show && as > hs} />
          <TeamRow t={g.home} mine={starred(g.home)} show={show} lead={show && hs > as} />
        </>
      )}
      {card && <FightList g={g} hidden={hidden} />}
      {g.broadcasts.length > 0 && <div className="muted small">TV: {g.broadcasts.join(', ')}</div>}
      {!alone && (
        // (come to from another game, it is always Watch that has the highlight, not whichever button is above it)
        <div className="game-actions" data-nav-group={'game-' + g.id} data-nav-entry="always">
          {opts.length === 0 ? (
            <>
              <span className="muted small game-streams">{
                g.state === 'post' ? "Not in your provider's catch-up." : 'None of your channels list this game.'
              }</span>
              {g.state !== 'pre' && !card && <DetailsButton ref={detailsButton} onClick={() => setDetails(true)} />}
            </>
          ) : (
            <>
              <button ref={buttons.watch} data-nav-chosen className="btn small game-play" onClick={() => open('watch')}
                title={replay
                  ? `Watch the whole game from your provider's catch-up${where}`
                  : opts.length === 1 ? `Watch on ${opts[0].channel.name}`
                  : `Choose one of the ${opts.length} streams that show this game`}>
                <Icon name={replay ? 'catchup' : 'play'} size={14} />{replay ? 'Replay' : 'Watch'}
              </button>
              {/* What is set says more than how many streams there are (the menu has those) */}
              <span className="muted small game-streams">
                {reminded || recorded ? (
                  <>
                    {reminded && <span className="game-set">Reminder set</span>}
                    {reminded && recorded && ' · '}
                    {recorded && <span className="game-set record">{later ? 'Will record' : 'Recording'}</span>}
                  </>
                ) : opts.length === 1 ? 'on ' + opts[0].channel.name : many}
              </span>
              {g.state !== 'pre' && !card && <DetailsButton ref={detailsButton} onClick={() => setDetails(true)} />}
              {/* A reminder is for a game still to come; a recording can start while it is on.
                  Round buttons, filled while one is set, keep the row to one line on a narrow card */}
              {later && (
                <button
                  ref={buttons.remind}
                  className={'ib game-toggle' + (reminded ? ' on' : '')}
                  onClick={() => open('remind')}
                  aria-pressed={!!reminded}
                  aria-label={reminded ? 'Reminder set' : 'Remind me'}
                  title={reminded ? `Reminder set, on ${reminded}. Press to change it or take it off.`
                    : opts.length === 1 ? `Remind me when this is about to start, on ${opts[0].channel.name}`
                    : 'Remind me when this is about to start: choose the stream'}
                >
                  <Icon name="bell" size={17} />
                </button>
              )}
              {g.state !== 'post' && (
                <button
                  ref={buttons.record}
                  className={'ib game-toggle record' + (recorded ? ' on' : '')}
                  onClick={() => open('record')}
                  aria-pressed={!!recorded}
                  aria-label={recorded ? (later ? 'Will record' : 'Recording') : 'Record'}
                  title={recorded ? `${later ? 'Will record' : 'Recording'}, on ${recorded}. Press to change it or take it off.`
                    : opts.length === 1 ? `Record this on ${opts[0].channel.name}`
                    : 'Record this: choose the stream. With no guide entry for it, extra time is allowed for a game that runs long.'}
                >
                  <Icon name="record" size={17} />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {reruns.length > 0 && (
        <ShownAgain g={g} opts={reruns} title={short}>
          {alone && !card && <DetailsButton ref={detailsButton} onClick={() => setDetails(true)} />}
        </ShownAgain>
      )}
      {menu && (
        <StreamMenu
          title={menu === 'remind' ? `Remind me: ${title}`
            : menu === 'record' ? `Record: ${title}`
            : replay ? `Replay: ${title}`
            : title}
          note={menu === 'watch' ? (replay ? `From your provider's catch-up: ${many}` : many)
            : `Choose the stream ${menu === 'remind' ? 'to be reminded on' : 'to record'}${(menu === 'remind' ? reminded : recorded) ? '. Choose a marked one to take it off' : ''}.`}
          marks={menu === 'remind' ? booked.remind : menu === 'record' ? booked.record : undefined}
          mark={menu === 'remind' ? 'Reminder set' : later ? 'Will record' : 'Recording'}
          tone={menu === 'record' ? 'record' : undefined}
          opts={opts} live={g.state === 'in'} onPick={(o) => { closeMenu(); pick(menu, o) }} onClose={closeMenu}
        />
      )}
      {details && <GameStatsDialog g={g} hidden={hidden} onClose={closeDetails} />}
      <div className="sr-only">{scoreLine(g, hidden)}</div>
    </div>
  )
})

const DetailsButton = ({ ref, onClick }: { ref: Ref<HTMLButtonElement>, onClick: () => void }) => (
  <button
    ref={ref}
    className="ib game-toggle details"
    onClick={onClick}
    aria-label="Game stats"
    title="Who scored, shots and the players' numbers"
  >
    <Icon name="chart" size={17} />
  </button>
)

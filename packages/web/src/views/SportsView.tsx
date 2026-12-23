// Sports: today's games for the leagues you follow, live scores, and where to watch each one.

import { useCallback, useEffect, useMemo, useRef, useState, memo, type Ref } from 'react'
import { useSports, useHidden, watchSports, refreshSports, scoreLine } from '../sports/store'
import { dayOf, hide, hidingOf, statusOf } from '../sports/spoilers'
import { LEAGUES, type Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { settingsStore, useSettings, useApp } from '../app/state'
import { updateSettings } from '../app/actions'
import { player } from '../player/controller'
import { openSettings } from '../app/nav'
import { userCountry } from '../lib/region'
import { COUNTRY_NAMES } from '@broadcastr/core/lib/region'
import { toggleSchedule, scheduleIndex } from '../app/scheduler'
import { Icon } from '../ui/Icon'
import { TeamLogo } from '../ui/Logo'
import { fmtTime } from '@broadcastr/core/lib/util'
import { GameStatsDialog } from './sports/GameStats'
import { StreamMenu, useRanked } from './sports/StreamMenu'
import { useNow, useSticky } from '../lib/hooks'

export function SportsView () {
  useEffect(() => watchSports(), [])
  const { games, tomorrow, yesterday, options, updated, loading, error } = useSports((s) => ({
    games: s.games,
    tomorrow: s.tomorrow,
    yesterday: s.yesterday,
    options: s.options,
    updated: s.updated,
    loading: s.loading,
    error: s.error,
  }))
  const leagues = useSettings((s) => s.sportsLeagues)
  const enabled = useSettings((s) => s.sportsScores)
  const [day, setDay] = useSticky<'yesterday' | 'today' | 'tomorrow'>('sports.day', 'today')
  const [savedLeague, setLeague] = useSticky<string>('sports.league', 'all', true)
  const league = savedLeague === 'all' || leagues.includes(savedLeague) ? savedLeague : 'all'
  useNow(30_000)
  if (!enabled) {
    return (
      <div className="page">
        <h1>Sports</h1>
        <div className="empty-card">
          <Icon name="trophy" size={36} />
          <p>
            Live scores are turned off. When on, broadcastr asks ESPN's public scoreboard for the leagues you
            follow (nothing about you or your provider is sent) and shows which of your channels carry each game.
          </p>
          <button
            title="Fetch today's games and scores from ESPN while the app is open"
            className="btn"
            onClick={() => updateSettings({ sportsScores: true })}
          >
            Turn on live scores
          </button>
        </div>
      </div>
    )
  }

  const list = (day === 'today' ? games : day === 'yesterday' ? yesterday : tomorrow).filter((g) =>
    league === 'all' || g.league === league)
  const live = list.filter((g) => g.state === 'in')
  const upcoming = list.filter((g) => g.state === 'pre')
  const final = list.filter((g) => g.state === 'post')

  return (
    <div className="dock-view sports-view">
    <div className="page sports">
      <div className="sports-head">
        <h1>Sports</h1>
        <div className="seg">
          <button className={day === 'yesterday' ? 'on' : ''} onClick={() => setDay('yesterday')}>Yesterday</button>
          <button className={day === 'today' ? 'on' : ''} onClick={() => setDay('today')}>Today</button>
          <button
            title="Games still to come"
            className={day === 'tomorrow' ? 'on' : ''}
            onClick={() => setDay('tomorrow')}
          >
            Upcoming
          </button>
        </div>
        <span className="grow" />
        <ScoresChoice yesterday={day === 'yesterday'} />
        <button
          title="Fetch the latest games and scores now"
          className="ib"
          onClick={() => refreshSports()}
          aria-label="Refresh scores"
          disabled={loading}
        >
          <Icon name="refresh" />
        </button>
      </div>
      <div className="chips league-chips">
        <button className={'fchip' + (league === 'all' ? ' on' : '')} onClick={() => setLeague('all')}>All</button>
        {LEAGUES.filter((l) => leagues.includes(l.id)).map((l) => (
          <button key={l.id} className={'fchip' + (league === l.id ? ' on' : '')} onClick={() => setLeague(l.id)}>
            {l.short}
          </button>
        ))}
        <button
          title="Choose which leagues you follow, and your home country for picking streams"
          className="fchip more"
          onClick={() => openSettings('sports')}
        >
          Leagues…
        </button>
      </div>
      {error && !list.length && <p className="error-text">Couldn't load scores: {error}</p>}
      {!list.length && !error && (
        <div className="empty-card">
          <p>
            {loading ? 'Loading games…'
              : day === 'today' ? 'No games today for the leagues you follow.'
              : day === 'yesterday' ? 'No games yesterday for the leagues you follow.'
              : 'Nothing scheduled yet for the leagues you follow.'}
          </p>
        </div>
      )}
      {live.length > 0 && (
        <Section
          title="Live now"
          games={live}
          options={options}
          byLeague={league === 'all'}
        />
      )}
      {upcoming.length > 0 && (
        <Section
          title="Upcoming"
          games={upcoming}
          options={options}
          byLeague={league === 'all'}
        />
      )}
      {final.length > 0 && (
        <Section title="Final" games={final} options={options} byLeague={league === 'all'} />
      )}
      {updated > 0 && (
        <p className="muted small">
          Scores from ESPN ·
          updated {new Date(updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
        </p>
      )}
    </div>
    </div>
  )
}

/**
 * Which scores show: all, none, or all but those of one day. That is today, or yesterday while its games are
 * shown: hidden today, it is still hidden there tomorrow, and can be shown again.
 */
function ScoresChoice ({ yesterday }: { yesterday: boolean }) {
  const spoilerFree = useSettings((s) => s.spoilerFree)
  const spoilerDays = useSettings((s) => s.spoilerDays)
  const at = new Date()
  if (yesterday) at.setDate(at.getDate() - 1)
  const day = dayOf(at.getTime())
  const name = yesterday ? 'yesterday' : 'today'
  return (
    <select
      className="scores-choice"
      aria-label="Scores"
      title={`Hide the scores of ${name}'s games, or of all games. A day you hide stays hidden, so you can still watch its games later without knowing how they ended.`}
      value={hidingOf({ spoilerFree, spoilerDays }, day)}
      onChange={(e) => updateSettings(hide(settingsStore.get(), e.target.value as 'all' | 'day' | 'none', day))}
    >
      <option value="none">Show scores</option>
      <option value="day">Hide {name}'s scores</option>
      <option value="all">Hide all scores</option>
    </select>
  )
}

/**
 * One heading's games: live, upcoming or final. With every league shown, each league's games are
 * together under its name, in the order of the league buttons; a game keeps its place within them.
 */
function Section ({ title, games, options, byLeague }: {
  title: string, games: Game[], options: Map<string, WatchOption[]>, byLeague: boolean
}) {
  const hidden = useHidden()
  const groups = useMemo(() => {
    if (!byLeague) return [{ id: '', name: '', games }]
    const order = new Map(LEAGUES.map((l, i) => [l.id, i]))
    const byId = new Map<string, { id: string, name: string, games: Game[] }>()
    for (const g of games) {
      if (!byId.has(g.league)) byId.set(g.league, { id: g.league, name: g.leagueName, games: [] })
      byId.get(g.league)!.games.push(g)
    }
    return [...byId.values()].sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999))
  }, [games, byLeague])
  // One league: its name is on every card, a heading would only repeat it
  const headed = groups.length > 1
  const grid = (list: Game[]) => (
    <div className="game-grid">
      {list.map((g) => <GameCard key={g.id} g={g} opts={options.get(g.id) ?? NONE} hidden={hidden(g)} />)}
    </div>
  )
  return (
    <section>
      <h3>{title} <span className="muted">{games.length}</span></h3>
      {headed ? groups.map((l) => (
        <div key={l.id} className="league-group">
          <h4>{l.name} <span className="muted">{l.games.length}</span></h4>
          {grid(l.games)}
        </div>
      )) : grid(games)}
    </section>
  )
}

const TeamRow = ({ t, show, lead, fighter }: { t: Game['home'], show: boolean, lead: boolean, fighter?: boolean }) => (
  <div className={'team' + (lead ? ' lead' : '') + (fighter ? ' fighter' : '')}>
    <TeamLogo team={t} />
    <span className="team-name">{t.name}</span>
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

/** (the same one each time, so a card without streams isn't drawn again for it) */
const NONE: WatchOption[] = []

type Pick = 'watch' | 'remind' | 'record'
const HOUR = 3600_000

/** When a stream shows the game: its guide's programme, else the game's start and time for it to run long */
function slotOf (o: WatchOption, g: Game, kind: 'remind' | 'record', title: string) {
  const long = (kind === 'record' ? (g.fights ? 6.5 : 3.5) : 3) * HOUR
  return { start: o.programme?.start ?? g.start, stop: o.programme?.stop ?? g.start + long, title }
}

/** Which of a game's streams have a reminder or a recording set (by channel id) */
function useBooked (g: Game, opts: WatchOption[]) {
  const version = useApp((s) => s.versions.schedules)
  const [booked, setBooked] = useState({ remind: new Set<string>(), record: new Set<string>() })
  useEffect(() => {
    let here = true
    scheduleIndex().then((index) => {
      if (!here) return
      const remind = new Set<string>(), record = new Set<string>()
      for (const o of opts) {
        const kinds = index.get(`${o.channel.id}|${o.programme?.start ?? g.start}`)
        if (kinds?.has('remind')) remind.add(o.channel.id)
        if (kinds?.has('record')) record.add(o.channel.id)
      }
      setBooked({ remind, record })
    }, () => undefined)
    return () => { here = false }
  }, [g.start, opts, version])
  return booked
}

const GameCard = memo(function GameCard ({ g, opts: rawOpts, hidden }: {
  g: Game
  opts: WatchOption[]
  hidden: boolean
}) {
  const opts = useRanked(rawOpts)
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
        }
        : { kind: 'live', channel },
      { lineup: opts.map((x) => x.channel), mode: 'dock' }
    )
    document.querySelector('.sports-view .page')?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  // (on a stream that has one already, it is taken off)
  const book = (kind: 'remind' | 'record', o: WatchOption) =>
    void toggleSchedule(kind, o.channel, slotOf(o, g, kind, short))
  const pick = (kind: Pick, o: WatchOption) => kind === 'watch' ? watch(o) : book(kind, o)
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
          <TeamRow t={g.away} show={show} lead={show && as > hs} />
          <TeamRow t={g.home} show={show} lead={show && hs > as} />
        </>
      )}
      {card && <FightList g={g} hidden={hidden} />}
      {g.broadcasts.length > 0 && <div className="muted small">TV: {g.broadcasts.join(', ')}</div>}
      <div className="game-actions">
        {opts.length === 0 ? (
          <>
            <span className="muted small game-streams">{
              g.state === 'post' ? "Not in your provider's catch-up." : 'None of your channels list this game.'
            }</span>
            {g.state !== 'pre' && !card && <DetailsButton ref={detailsButton} onClick={() => setDetails(true)} />}
          </>
        ) : (
          <>
            <button ref={buttons.watch} className="btn small game-play" onClick={() => open('watch')}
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

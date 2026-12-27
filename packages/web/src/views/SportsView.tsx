// Sports: today's games for the leagues you follow, live scores, and where to watch each one.

import { useEffect, useMemo } from 'react'
import { useSports, useHidden, watchSports, refreshSports } from '../sports/store'
import { dayOf, hide, hidingOf, daysBefore } from '../sports/spoilers'
import { LEAGUES, type Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { isFavouriteGame } from '@broadcastr/core/sports/teams'
import { settingsStore, useSettings } from '../app/state'
import { updateSettings } from '../app/actions'
import { openSettings } from '../app/nav'
import { Icon } from '../ui/Icon'
import { GameCard } from './sports/GameCard'
import { useNow, useSticky } from '../lib/hooks'

export function SportsView () {
  useEffect(() => watchSports(), [])
  const { games, tomorrow, yesterday, older, options, updated, loading, error } = useSports((s) => ({
    games: s.games,
    tomorrow: s.tomorrow,
    yesterday: s.yesterday,
    older: s.older,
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

  const inLeague = (g: Game) => league === 'all' || g.league === league
  const list = (day === 'today' ? games : day === 'yesterday' ? yesterday : tomorrow).filter(inLeague)
  // Yesterday's page goes on with the days before it, as far as their games can still be watched
  const before = day !== 'yesterday' ? [] : daysBefore().slice(1)
    .map((d) => older.filter((g) => dayOf(g.start) === d && inLeague(g)))
    .filter((l) => l.length)
  const live = list.filter((g) => g.state === 'in')
  const upcoming = list.filter((g) => g.state === 'pre')
  const final = list.filter((g) => g.state === 'post')

  return (
    <div className="dock-view sports-view">
    {/* (games that are on none of your channels have nothing to press: down moves the page along them) */}
    <div className="page sports" data-nav-read>
      <div className="sports-head" data-nav-group="toolbar">
        <h1>Sports</h1>
        <div className="seg">
          <button
            aria-pressed={day === 'yesterday'} className={day === 'yesterday' ? 'on' : ''}
            onClick={() => setDay('yesterday')}
          >
            Yesterday
          </button>
          <button
            aria-pressed={day === 'today'} className={day === 'today' ? 'on' : ''}
            onClick={() => setDay('today')}
          >
            Today
          </button>
          <button
            title="Games still to come"
            aria-pressed={day === 'tomorrow'}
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
        <button
          aria-pressed={league === 'all'} className={'fchip' + (league === 'all' ? ' on' : '')}
          onClick={() => setLeague('all')}
        >
          All
        </button>
        {LEAGUES.filter((l) => leagues.includes(l.id)).map((l) => (
          <button
            key={l.id} aria-pressed={league === l.id} className={'fchip' + (league === l.id ? ' on' : '')}
            onClick={() => setLeague(l.id)}
          >
            {l.short}
          </button>
        ))}
        <button
          title="Choose which leagues you follow, your favourite teams, and your home country for picking streams"
          className="fchip more"
          onClick={() => openSettings('sports')}
        >
          Leagues & teams…
        </button>
      </div>
      {error && !list.length && !before.length && <p className="error-text">Couldn't load scores: {error}</p>}
      {!list.length && !before.length && !error && (
        <div className="empty-card">
          <p>
            {loading ? 'Loading games…'
              : !leagues.length ? 'You don’t follow any leagues yet. Pick them under Leagues & teams.'
              : day === 'today' ? 'No games today for the leagues you follow.'
              : day === 'yesterday' ? 'No games yesterday for the leagues you follow.'
              : 'Nothing scheduled yet for the leagues you follow.'}
          </p>
        </div>
      )}
      <div data-nav-default>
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
      {before.map((l) => (
        <Section
          key={dayOf(l[0].start)}
          title={new Date(l[0].start).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
            + ' · still to watch'}
          games={l}
          options={options}
          byLeague={league === 'all'}
        />
      ))}
      </div>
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
 * Which scores show: all, none, or all but those of the page: today's, or those of yesterday and the days before
 * it. Hidden today, they are still hidden there tomorrow, and can be shown again.
 */
function ScoresChoice ({ yesterday }: { yesterday: boolean }) {
  const spoilerFree = useSettings((s) => s.spoilerFree)
  const spoilerDays = useSettings((s) => s.spoilerDays)
  const days = yesterday ? daysBefore() : [dayOf(Date.now())]
  const whose = yesterday ? 'these' : "today's"
  return (
    <select
      className="scores-choice"
      aria-label="Scores"
      title={`Hide ${whose} scores, or all scores. A day you hide stays hidden, so you can still watch its games later without knowing how they ended.`}
      value={hidingOf({ spoilerFree, spoilerDays }, days[0])}
      onChange={(e) => updateSettings(hide(settingsStore.get(), e.target.value as 'all' | 'day' | 'none', days))}
    >
      <option value="none">Show scores</option>
      <option value="day">Hide {whose} scores</option>
      <option value="all">Hide all scores</option>
    </select>
  )
}

/**
 * One heading's games: live, upcoming or final. With every league shown, each league's games are
 * together under its name, in the order of the league buttons; a game keeps its place within them. Those of
 * favourite teams come before all that.
 */
function Section ({ title, games, options, byLeague }: {
  title: string, games: Game[], options: Map<string, WatchOption[]>, byLeague: boolean
}) {
  const hidden = useHidden()
  const teams = useSettings((s) => s.sportsTeams)
  const groups = useMemo(() => {
    const mine = games.filter((g) => isFavouriteGame(g, teams))
    const others = games.filter((g) => !mine.includes(g))
    if (!byLeague) return [{ id: '', name: '', games: [...mine, ...others] }]
    const order = new Map(LEAGUES.map((l, i) => [l.id, i]))
    const byId = new Map<string, { id: string, name: string, games: Game[] }>()
    for (const g of others) {
      if (!byId.has(g.league)) byId.set(g.league, { id: g.league, name: g.leagueName, games: [] })
      byId.get(g.league)!.games.push(g)
    }
    const leagues = [...byId.values()].sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999))
    return mine.length ? [{ id: 'mine', name: 'Your teams', games: mine }, ...leagues] : leagues
  }, [games, byLeague, teams])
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

/** (the same one each time, so a card without streams isn't drawn again for it) */
const NONE: WatchOption[] = []

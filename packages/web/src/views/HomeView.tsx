// Home: what you were watching, your channels and what is on them, new episodes, what is coming up, today's
// games and what is recommended. One row each, and a row with nothing in it isn't there.

import { isFavouriteGame } from '@broadcastr/core/sports/teams'
import { useEffect, useState, type ReactNode } from 'react'
import { PICKS, type ContinueItem } from '@broadcastr/core/prefs'
import type { Channel, Movie, Schedule, Series } from '@broadcastr/core/types'
import { rowIdFor } from '@broadcastr/core/lib/variants'
import { navigate } from '../app/nav'
import { useChannelPlaying } from '../app/playing'
import { useSettings } from '../app/state'
import { backend } from '../backend'
import { channelsFor, vodFor } from '../data/queries'
import { useAsync, useDataVersion, useEpgVersion, useNow } from '../lib/hooks'
import { useSports, watchSports } from '../sports/store'
import { listIs } from '../player/listGroup'
import { usePlayer } from '../player/state'
import { streamsOf } from '../player/streams'
import { ContinueShelf } from '../ui/ContinueRow'
import { Icon } from '../ui/Icon'
import { HomeSkeleton } from '../ui/Skeleton'
import { BookedCard, ChannelCard, FreshCard, GameTile, TitleCard } from './home/cards'

/** The most a row holds. The rest is on the page it comes from. */
const MOST = 30
const MOST_BOOKED = 12
/** How long the rows below today's games wait for the games to be known (ms) */
const GAMES_WAIT = 4000

/** Its answer, or nothing when it can't be had: one row missing is no reason to hold back the others */
const orNone = <T,>(ask: Promise<T[]>) => ask.catch(() => [] as T[])

interface Yours { favorites: boolean, list: Channel[] }
/** Your favorites; without any, the channels you watched last */
async function yourChannels (): Promise<Yours> {
  const favorites = await orNone(channelsFor('fav'))
  const yours = favorites.length
    ? { favorites: true, list: favorites }
    : { favorites: false, list: await orNone(channelsFor('recent')) }
  // (what plays from this row remembers the group it is: "Now playing" comes back to it)
  listIs(yours.list, yours.favorites ? 'fav' : 'recent')
  return yours
}

/** Reminders and recordings still to come, the next one first */
async function comingUp () {
  const all = await orNone(backend.schedules())
  return all
    // (one from the archive has been shown already: it is saved when there is a moment for it)
    .filter((s) => !s.archive && (s.status === 'pending' || s.status === 'active'))
    .sort((a, b) => a.start - b.start)
    .slice(0, MOST_BOOKED)
}

export function HomeView () {
  const watched = useDataVersion('progress', 'movies', 'series')
  const [unfinished] = useAsync<ContinueItem[] | null>(() => orNone(backend.continueItems()), [watched], null)
  const lists = useDataVersion('channels', 'sources', 'favorites', 'epg', 'pins', 'chanPrefs', 'plays')
  const [yours] = useAsync<Yours | null>(yourChannels, [lists], null)
  const shows = useDataVersion('series', 'sources', 'favorites', 'matches')
  const [fresh] = useAsync<Series[] | null>(
    () => orNone(vodFor('series', 'new') as Promise<Series[]>),
    [shows],
    null
  )
  const schedules = useDataVersion('schedules')
  const [booked] = useAsync<Schedule[] | null>(comingUp, [schedules], null)
  // What is popular and new, of the titles there are: the same lists as "Recommended" in Movies and in Series
  const wanted = useSettings((s) => s.homePicks)
  const titles = useDataVersion('movies', 'series', 'sources', 'matches', 'picks')
  const [picks] = useAsync<{ movies: Movie[], shows: Series[] } | null>(
    async () => (wanted
      ? {
        movies: await orNone(vodFor('movie', PICKS) as Promise<Movie[]>),
        shows: await orNone(vodFor('series', PICKS) as Promise<Series[]>),
      }
      : { movies: [], shows: [] }),
    [wanted, titles],
    null
  )
  const { games, options, known } = useTodaysGames()
  // The games come when the scores do, which may be a moment later. What is below them waits for that (but not
  // for ever): a row that turned up above it would push it from under the highlight
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), GAMES_WAIT)
    return () => clearTimeout(t)
  }, [])
  const after = known || waited

  // The rows come together: one that turned up later would push the others from under the highlight
  if (!unfinished || !yours || !fresh || !booked || !picks) return <div className="page home"><HomeSkeleton /></div>
  const any = unfinished.length || yours.list.length || fresh.length || booked.length || games.length
    || picks.movies.length || picks.shows.length
  if (!any) return <Nothing />
  // (line by line: up and down visit every row, also one that is shorter than where you are in this one)
  return (
    <div className="page home" data-nav-default data-nav-lines>
      <ContinueShelf items={unfinished} />
      {yours.list.length > 0 && <OnNow {...yours} />}
      {fresh.length > 0 && (
        <Shelf title="New episodes" name="fresh">
          {fresh.slice(0, MOST).map((s) => <FreshCard key={s.id} s={s} />)}
        </Shelf>
      )}
      {booked.length > 0 && <ComingUp items={booked} />}
      {games.length > 0 && (
        <Shelf title="Today's games" name="games">
          {games.slice(0, MOST).map((g) => <GameTile key={g.id} g={g} options={options.get(g.id)!} />)}
        </Shelf>
      )}
      {after && picks.movies.length > 0 && (
        <Shelf title="Recommended movies" name="picks-movies">
          {picks.movies.slice(0, MOST).map((m) => <TitleCard key={m.id} kind="movie" t={m} />)}
        </Shelf>
      )}
      {after && picks.shows.length > 0 && (
        <Shelf title="Recommended shows" name="picks-shows">
          {picks.shows.slice(0, MOST).map((s) => <TitleCard key={s.id} kind="series" t={s} />)}
        </Shelf>
      )}
    </div>
  )
}

function Shelf ({ title, name, children }: { title: string, name: string, children: ReactNode }) {
  return (
    <div className="shelf">
      <h3>{title}</h3>
      <div className="shelf-row" data-nav-group={'home-' + name}>{children}</div>
    </div>
  )
}

function OnNow ({ favorites, list }: Yours) {
  useEpgVersion()
  const now = useNow(30_000)
  const playing = useChannelPlaying()
  const streams = usePlayer(streamsOf)
  const row = playing && rowIdFor(list, playing.id, streams)
  return (
    <Shelf title={favorites ? 'On your channels now' : 'On the channels you watched'} name="channels">
      {list.slice(0, MOST).map((c) => (
        <ChannelCard key={c.id} ch={c} lineup={list} now={now} playing={c.id === row ? playing : null} />
      ))}
    </Shelf>
  )
}

function ComingUp ({ items }: { items: Schedule[] }) {
  const now = useNow(30_000)
  return (
    <Shelf title="Coming up" name="booked">
      {items.map((s) => <BookedCard key={s.id} s={s} now={now} />)}
    </Shelf>
  )
}

/** Today's games that are on one of your channels and aren't over: favourite teams first, then the ones being played */
function useTodaysGames () {
  const on = useSettings((s) => s.sportsEnabled && s.sportsScores)
  const leagues = useSettings((s) => s.sportsLeagues.length > 0)
  const teams = useSettings((s) => s.sportsTeams)
  useEffect(() => on ? watchSports() : undefined, [on])
  const all = useSports((s) => s.games)
  const options = useSports((s) => s.options)
  // (known: the scores have answered once, or there are none to ask for)
  const known = useSports((s) => s.updated > 0 || !!s.error) || !on || !leagues
  const games = (on ? all : [])
    .filter((g) => g.state !== 'post' && options.get(g.id)?.length)
    .sort((a, b) => Number(isFavouriteGame(b, teams)) - Number(isFavouriteGame(a, teams))
      || Number(b.state === 'in') - Number(a.state === 'in') || a.start - b.start)
  return { games, options, known }
}

function Nothing () {
  return (
    <div className="page home" data-nav-default>
      <div className="empty-card">
        <Icon name="home" size={36} />
        <p>
          This page fills itself: what you are in the middle of, the channels you mark as favorites and what is
          on them, new episodes of your shows, and what you set to record.
        </p>
        <div className="row center">
          <button className="btn" onClick={() => navigate('live')}>
            <Icon name="guide" size={16} />
            Open the guide
          </button>
          <button className="btn ghost" onClick={() => navigate('movies')}>
            <Icon name="movie" size={16} />
            Movies
          </button>
        </div>
      </div>
    </div>
  )
}

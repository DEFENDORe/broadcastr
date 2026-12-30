// Home, which is a profile's own: a greeting, the thing it was in the middle of at the top with one button to go on
// with it, and under that a row for each thing it may want next. What it usually has on at about this time, its
// channels and what is on them, today's games, new episodes, more like what it watched (data/forYou.ts on the
// server), what is coming up, what is watched everywhere this week, and what was added last. A row with nothing in
// it isn't there.

import { isFavouriteGame } from '@broadcastr/core/sports/teams'
import { useEffect, useState, type ReactNode } from 'react'
import { PICKS, type ContinueItem } from '@broadcastr/core/prefs'
import type { Channel, Movie, Schedule, Series } from '@broadcastr/core/types'
import { dayLabel, errMsg } from '@broadcastr/core/lib/util'
import { rowIdFor } from '@broadcastr/core/lib/variants'
import { navigate } from '../app/nav'
import { useChannelPlaying } from '../app/playing'
import { bump, useApp, useSettings, type View } from '../app/state'
import { backend } from '../backend'
import { channelsFor, vodFor } from '../data/queries'
import { useAsync, useDataVersion, useEpgVersion, useNow } from '../lib/hooks'
import { useSports, watchSports } from '../sports/store'
import { listIs } from '../player/listGroup'
import { usePlayer } from '../player/state'
import { streamsOf } from '../player/streams'
import { ContinueShelf } from '../ui/ContinueRow'
import { Failed } from '../ui/Failed'
import { Icon } from '../ui/Icon'
import { HomeSkeleton } from '../ui/Skeleton'
import { BookedCard, ChannelCard, FreshCard, GameTile, TitleCard } from './home/cards'
import { ResumeHero } from './home/Hero'
import { Featured, ScrollRow } from './vod/Discover'

/** The most a row holds. The rest is on the page it comes from. */
const MOST = 30
const MOST_BOOKED = 12
/** How long the rows below today's games wait for the games to be known (ms) */
const GAMES_WAIT = 4000

/** The rows that could not be had, and why: with nothing at all to show, that is said and not that there is nothing */
const missed = new Map<string, string>()

/** Its answer, or nothing when it can't be had: one row missing is no reason to hold back the others */
const orNone = <T,>(row: string, ask: Promise<T[]>) => ask.then(
  (list) => { missed.delete(row); return list },
  (e) => { missed.set(row, errMsg(e)); return [] as T[] }
)

/** The movies and the shows of one of the server's own groups, asked for together */
async function both (row: string, group: string) {
  const [movies, shows] = await Promise.all([
    orNone(row + ' movies', vodFor('movie', group) as Promise<Movie[]>),
    orNone(row + ' shows', vodFor('series', group) as Promise<Series[]>),
  ])
  return { movies, shows }
}

interface Yours { favorites: boolean, list: Channel[] }
/** Your favorites; without any, the channels you watched last */
async function yourChannels (): Promise<Yours> {
  const favorites = await orNone('fav', channelsFor('fav'))
  const yours = favorites.length
    ? { favorites: true, list: favorites }
    : { favorites: false, list: await orNone('recent', channelsFor('recent')) }
  // (what plays from this row remembers the group it is: "Now playing" comes back to it)
  listIs(yours.list, yours.favorites ? 'fav' : 'recent')
  return yours
}

/** Reminders and recordings still to come, the next one first */
async function comingUp () {
  const all = await orNone('booked', backend.schedules())
  return all
    // (one from the archive has been shown already: it is saved when there is a moment for it)
    .filter((s) => !s.archive && (s.status === 'pending' || s.status === 'active'))
    .sort((a, b) => a.start - b.start)
    .slice(0, MOST_BOOKED)
}

export function HomeView () {
  const watched = useDataVersion('progress', 'movies', 'series', 'episodes', 'matches')
  const [unfinished] = useAsync<ContinueItem[] | null>(
    () => orNone('continue', backend.continueItems()), [watched], null
  )
  const lists = useDataVersion('channels', 'sources', 'favorites', 'epg', 'pins', 'chanPrefs', 'plays')
  const [yours] = useAsync<Yours | null>(yourChannels, [lists], null)
  const shows = useDataVersion('series', 'sources', 'favorites', 'matches')
  const [fresh] = useAsync<Series[] | null>(
    () => orNone('fresh', vodFor('series', 'new') as Promise<Series[]>),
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
      ? both('picked', PICKS)
      : { movies: [], shows: [] }),
    [wanted, titles],
    null
  )
  // The profile's own: the channels it usually has on at about this time, and more like what it watched
  const [usual] = useAsync<Channel[] | null>(() => orNone('usual', channelsFor('usual')), [lists], null)
  const [forYou] = useAsync<Awaited<ReturnType<typeof backend.forYou>> | null>(
    () => orNone('for you', backend.forYou()), [titles, watched], null
  )
  // … and what was added last, of either kind
  const [added] = useAsync<{ movies: Movie[], shows: Series[] } | null>(
    () => both('new', 'recent'),
    [titles],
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
  if (!unfinished || !yours || !fresh || !booked || !picks || !usual || !forYou || !added) {
    return <div className="page home"><HomeSkeleton /></div>
  }
  const any = unfinished.length || yours.list.length || fresh.length || booked.length || games.length
    || picks.movies.length || picks.shows.length || added.movies.length || added.shows.length
  if (!any) {
    const [why] = missed.values()
    return why
      ? <div className="page home" data-nav-default><Failed failed={{ why, again: askAgain }} what="Home" /></div>
      : <Nothing />
  }
  // What is usually on, unless that is the same few channels the next row has anyway
  const mine = new Set(yours.list.map((c) => c.id))
  const habit = usual.length >= 2 && usual.some((c) => !mine.has(c.id)) ? usual : []
  // The top: what was left unfinished last, else the title most watched everywhere this week
  const [first, ...rest] = unfinished
  const top = picks.movies[0] ?? picks.shows[0]
  const posters = (kind: 'movie' | 'series', list: (Movie | Series)[]) =>
    list.slice(0, MOST).map((t) => <TitleCard key={t.id} kind={kind} t={t} />)
  // (line by line: up and down visit every row, also one that is shorter than where you are in this one)
  return (
    <div className="page home" data-nav-default data-nav-lines>
      <Hello />
      {first ? <ResumeHero it={first} />
        : top && <Featured kind={top === picks.movies[0] ? 'movie' : 'series'} title={top} stop />}
      <ContinueShelf items={rest} />
      {habit.length > 0 && (
        <Shelf title="Usually on about now" name="usual" count={habit.length} to="live">
          <Channels list={habit} />
        </Shelf>
      )}
      {yours.list.length > 0 && (
        <Shelf
          title={yours.favorites ? 'On your channels now' : 'On the channels you watched'}
          name="channels" count={yours.list.length} to="live"
        >
          <Channels list={yours.list} />
        </Shelf>
      )}
      {games.length > 0 && (
        <Shelf title="Today's games" name="games" count={games.length} to="sports">
          {games.slice(0, MOST).map((g) => <GameTile key={g.id} g={g} options={options.get(g.id)!} />)}
        </Shelf>
      )}
      {fresh.length > 0 && (
        <Shelf title="New episodes" name="fresh" count={fresh.length} to="series">
          {fresh.slice(0, MOST).map((s) => <FreshCard key={s.id} s={s} />)}
        </Shelf>
      )}
      {after && forYou.map((row) => (
        <Shelf key={row.key} title={row.name} name={'for-' + row.key} count={row.items.length}>
          {posters(row.kind, row.items)}
        </Shelf>
      ))}
      {booked.length > 0 && <ComingUp items={booked} />}
      {after && picks.movies.length > 0 && (
        <Shelf title="Trending movies" name="picks-movies" count={picks.movies.length} to="movies">
          {posters('movie', picks.movies)}
        </Shelf>
      )}
      {after && picks.shows.length > 0 && (
        <Shelf title="Trending shows" name="picks-shows" count={picks.shows.length} to="series">
          {posters('series', picks.shows)}
        </Shelf>
      )}
      {after && added.movies.length > 0 && (
        <Shelf title="Movies added lately" name="added-movies" count={added.movies.length} to="movies">
          {posters('movie', added.movies)}
        </Shelf>
      )}
      {after && added.shows.length > 0 && (
        <Shelf title="Shows added lately" name="added-shows" count={added.shows.length} to="series">
          {posters('series', added.shows)}
        </Shelf>
      )}
    </div>
  )
}

/** Every row is asked for anew */
const askAgain = () => bump(['progress', 'channels', 'series', 'movies', 'schedules'])

/** Whose Home it is, and what day */
function Hello () {
  const name = useApp((s) => s.user?.name)
  const now = useNow(60_000)
  const hour = new Date(now).getHours()
  // ("Good night" is what is said on leaving)
  const part = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening'
  const day = new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
  return (
    <header className="home-hello">
      <h1>{part}{name ? `, ${name}` : ''}</h1>
      <span className="muted" title={dayLabel(now, now)}>{day}</span>
    </header>
  )
}

/** A row. Its name leads to the page it is from, for a mouse: no stop for a keyboard or a controller. */
function Shelf ({ title, name, count, to, children }: {
  title: string, name: string, count: number, to?: View, children: ReactNode
}) {
  return (
    <div className="shelf disc-row">
      <h3>
        {to
          ? (
            <button tabIndex={-1} onClick={() => navigate(to)} title={`Open ${to === 'live' ? 'Live TV' : to}`}>
              {title}<Icon name="right" size={14} />
            </button>
          )
          : title}
      </h3>
      <ScrollRow group={'home-' + name} count={count}>{children}</ScrollRow>
    </div>
  )
}

/** Channels, each with what is on it */
function Channels ({ list }: { list: Channel[] }) {
  useEpgVersion()
  const now = useNow(30_000)
  const playing = useChannelPlaying()
  const streams = usePlayer(streamsOf)
  const row = playing && rowIdFor(list, playing.id, streams)
  return (
    <>
      {list.slice(0, MOST).map((c) => (
        <ChannelCard key={c.id} ch={c} lineup={list} now={now} playing={c.id === row ? playing : null} />
      ))}
    </>
  )
}

function ComingUp ({ items }: { items: Schedule[] }) {
  const now = useNow(30_000)
  return (
    <Shelf title="Coming up" name="booked" count={items.length} to="recordings">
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
          This page fills itself: what you are in the middle of, the channels you mark as favourites and what is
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

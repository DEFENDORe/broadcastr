// The docked player used across the app (Movies, Series, Recordings): video on the left, what's playing on the right.
// Live TV and Sports have their own info panels but share the same layout.

import { episodeLabel } from '@broadcastr/core/lib/episodeNumbers'
import { isWeakPoster, fallbackPoster } from '../data/art'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { ReactNode } from 'react'
import { player } from '../player/controller'
import { usePlayer, playerStore } from '../player/state'
import { PlayerFrame } from '../player/PlayerFrame'
import { toggleFull } from '../player/fullscreen'
import { navStore, useNav } from '../app/nav'
import { goToNowPlaying } from '../app/nowPlaying'
import { backend } from '../backend'
import { Icon } from './Icon'
import { Logo, Poster } from './Logo'
import { inOrder } from '@broadcastr/core/lib/episodes'
import { fmtDuration } from '@broadcastr/core/lib/util'

export function DockHero ({ info }: { info?: ReactNode }) {
  const mode = usePlayer((s) => s.mode)
  const hasItem = usePlayer((s) => !!s.item)
  if (!hasItem || mode !== 'dock') return null
  return (
    <div className="hero dock-hero">
      <div className="hero-player">{mode === 'dock' && <PlayerFrame variant="dock" />}</div>
      {info ?? <NowPlayingInfo />}
    </div>
  )
}

async function playNextEpisode () {
  const it = playerStore.get().item
  if (it?.kind !== 'episode') return
  const eps = (await backend.episodes(it.series.id)).sort(inOrder)
  const i = eps.findIndex((e) => e.id === it.episode.id)
  const next = eps[i + 1]
  if (next) player.play({ kind: 'episode', episode: next, series: it.series }, { mode: 'dock' })
}

/** Already looking at the page "Now playing" would open? */
function onItemPage (item: NonNullable<ReturnType<typeof playerStore.get>['item']>) {
  const n = navStore.get()
  if (item.kind === 'movie') return n.view === 'movies' && n.detail?.id === item.movie.id
  if (item.kind === 'episode') return n.view === 'series' && n.detail?.id === item.series.id
  if (item.kind === 'recording') return n.view === 'recordings'
  return false
}

function NowPlayingInfo () {
  useNav((s) => s.view + (s.detail?.id ?? ''))
  const item = usePlayer((s) => s.item)
  // (whole seconds: the position is reported twice a second, and nothing here shows less than a second)
  // (a recording says where it is in milliseconds)
  const position = usePlayer((s) => Math.floor(s.position / (s.timeshift ? 1000 : 1)))
  const duration = usePlayer((s) => s.duration)
  if (!item) return null
  let title = '', sub = '', desc = '', poster: string | undefined, logo: { src?: string, name: string } | null = null
  switch (item.kind) {
    case 'movie':
      title = displayTitle(item.movie.name); poster = item.movie.poster
      sub = [
        item.movie.year,
        item.movie.rating ? '★ ' + (+item.movie.rating).toFixed(1) : '',
        item.movie.group,
      ].filter(Boolean).join(' · ')
      break
    case 'episode':
      title = displayTitle(item.series.name); poster = item.series.poster
      sub = `${episodeLabel(item.episode)} · ${item.episode.title}`
      desc = item.episode.plot || item.series.plot || ''
      break
    case 'live': case 'catchup':
      title = item.kind === 'catchup' ? item.programme.title : item.channel.name
      sub = item.kind === 'catchup' ? `Catch-up · ${item.channel.name}` : 'Live TV'
      logo = { src: item.channel.logo, name: item.channel.name }
      break
    case 'recording':
      title = item.recording.title; sub = `Recording · ${item.recording.channelName ?? ''}`
      break
  }
  const timeLine = item.kind !== 'live' && duration > 0 ? `${fmtDuration(position)} / ${fmtDuration(duration)}` : ''
  return (
    <div className="hero-info now-playing">
      <div className="np-head">
        {(item.kind === 'movie' || item.kind === 'episode') && (
          <div className="np-poster">
            <Poster
              src={poster}
              name={title}
              fallback={() =>
                item.kind === 'movie' ? fallbackPoster('movie', item.movie)
                  : item.kind === 'episode' ? fallbackPoster('series', item.series)
                  : Promise.resolve(undefined)}
              prefer={item.kind === 'episode' && isWeakPoster('series', item.series)}
            />
          </div>
        )}
        {logo && <Logo src={logo.src} name={logo.name} />}
        <div className="np-text">
          <h1 className="hero-title">{title}</h1>
          <div className="hero-meta">{sub}{timeLine && <span className="muted"> · {timeLine}</span>}</div>
        </div>
      </div>
      {desc && <p className="hero-desc">{desc}</p>}
      <div className="row">
        <button title="Show the picture full screen (F)" className="btn" onClick={() => toggleFull('dock')}>
          <Icon name="play" size={16} />
          Full screen
        </button>
        {item.kind === 'episode' && (
          <button title="Play the episode after this one" className="btn ghost" onClick={playNextEpisode}>
            <Icon name="right" size={16} />
            Next episode
          </button>
        )}
        {!onItemPage(item) && (
          <button
            className="btn ghost"
            onClick={goToNowPlaying}
            title={item.kind === 'live' || item.kind === 'catchup' ? 'Show this channel in the TV guide'
              : item.kind === 'recording' ? 'Go to your recordings'
              : 'Open the page for what is playing'}
          >
            <Icon name="info" size={16} />
            {item.kind === 'live' || item.kind === 'catchup' ? 'Go to channel'
              : item.kind === 'recording' ? 'Recordings'
              : 'Details'}
          </button>
        )}
        <button title="Stop playing and close the player" className="btn ghost" onClick={() => player.stop()}>
          <Icon name="stop" size={16} />
          Stop
        </button>
      </div>
    </div>
  )
}

// The top of Home: the thing somebody was in the middle of, large, with the one button that goes on with it. A TV
// that is switched on to carry on with last night's film needs one press of OK for it.

import type { ContinueItem } from '@broadcastr/core/prefs'
import { fmtDuration } from '@broadcastr/core/lib/util'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { openTitle } from '../../app/nav'
import { player } from '../../player/controller'
import { Icon } from '../../ui/Icon'
import { useArt } from '../vod/hooks'

export function ResumeHero ({ it }: { it: ContinueItem }) {
  const kind = it.kind === 'movie' ? 'movie' : 'series'
  const title = it.kind === 'movie' ? it.movie : it.series
  const art = useArt(kind, title)
  const name = art?.title || displayTitle(title.name)
  const p = it.progress
  const left = p ? `${fmtDuration(Math.max(0, p.duration - p.position))} left` : ''
  const what = it.kind === 'movie' ? left
    : [`Season ${it.episode.season}, episode ${it.episode.episode}`, it.episode.title, left].filter(Boolean).join(' · ')
  const play = () => it.kind === 'movie'
    ? player.open({ kind: 'movie', movie: it.movie }, { mode: 'dock' })
    : player.open({ kind: 'episode', episode: it.episode, series: it.series }, { mode: 'dock' })
  const starts = it.kind === 'episode' && it.next
  return (
    <header className={'disc-hero home-hero' + (art && !art.backdrop ? ' plain' : '')} data-nav-group="home-hero">
      {art?.backdrop && (
        <div
          key={art.backdrop} className="disc-back" aria-hidden="true"
          style={{ backgroundImage: `url("${encodeURI(art.backdrop)}")` }}
        />
      )}
      <div className="disc-about">
        <span className="home-kicker">{starts ? 'Next up' : 'Continue watching'}</span>
        <h2>{name}</h2>
        {what && <div className="home-what">{what}</div>}
        {p && p.duration > 0 && (
          <div className="bar home-bar"><div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} /></div>
        )}
        <div className="home-hero-acts">
          <button className="btn primary" data-nav data-nav-default onClick={play} title={`${name}: ${what}`}>
            <Icon name="play" size={16} />
            {starts ? 'Play' : 'Resume'}
          </button>
          <button className="btn ghost" data-nav onClick={() => openTitle(kind, title.id)}>
            <Icon name="info" size={16} />
            Details
          </button>
        </div>
      </div>
    </header>
  )
}

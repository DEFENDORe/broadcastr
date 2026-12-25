// "Continue watching": a shelf (Home and the Activity page) and a grid (the category in Movies and Series).

import { isWeakPoster, fallbackPoster } from '../data/art'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { memo } from 'react'
import type { ContinueItem } from '@broadcastr/core/prefs'
import { backend } from '../backend'
import { useAsync, useDataVersion } from '../lib/hooks'
import { player } from '../player/controller'
import { Poster } from './Logo'
import { Icon } from './Icon'
import { openTitle } from '../app/nav'
import { isCouch } from '../input/couch'
import { openChoices } from '../input/picker'
import { fmtDuration } from '@broadcastr/core/lib/util'

export function ContinueRow () {
  const version = useDataVersion('progress', 'movies', 'series')
  const [items] = useAsync(() => backend.continueItems(), [version], [] as ContinueItem[])
  return <ContinueShelf items={items} />
}

export function ContinueShelf ({ items }: { items: ContinueItem[] }) {
  if (!items.length) return null
  return (
    <div className="shelf continue">
      <h3>Continue watching</h3>
      <div className="shelf-row" data-nav-group="continue-shelf">
        {items.map((it) => <ContinueCard key={it.kind === 'movie' ? it.movie.id : it.series.id} it={it} />)}
      </div>
    </div>
  )
}

/** Everything there is to continue, wrapped over as many rows as it needs */
export function ContinueGrid ({ items, group, empty }: {
  items: ContinueItem[]
  /** the name this list goes by for keyboard and controller navigation */
  group: string
  /** what to say when there is nothing to show */
  empty: string
}) {
  if (!items.length) return <div className="guide-empty">{empty}</div>
  return (
    <div className="continue-grid" data-nav-group={group} data-nav-default>
      {items.map((it) => <ContinueCard key={it.kind === 'movie' ? it.movie.id : it.series.id} it={it} />)}
    </div>
  )
}

const ContinueCard = memo(function ContinueCard ({ it }: { it: ContinueItem }) {
  const play = () => it.kind === 'movie'
    ? player.open({ kind: 'movie', movie: it.movie }, { mode: 'dock' })
    : player.open({ kind: 'episode', episode: it.episode, series: it.series }, { mode: 'dock' })
  /** Its own page: the versions, the cast, the other episodes */
  const page = () => it.kind === 'movie' ? openTitle('movie', it.movie.id) : openTitle('series', it.series.id)
  // The card itself plays on from where it was. Its page and taking it off the list are two small buttons over
  // the poster. Keyboard: up from the title is the first of them, left and right go between them, down is the
  // title again. TV layout: X (or Menu) offers both instead, so that going up is always going up.
  const onKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (isCouch()) {
      if (e.key !== 'i' && e.key !== 'ContextMenu') return
      openChoices(name, [
        { label: 'Play', run: play },
        { label: it.kind === 'movie' ? 'Open the movie’s page' : 'Open the show’s page', run: page },
        { label: 'Remove from Continue watching', run: () => void backend.hideContinue(it) },
      ])
      e.preventDefault()
      e.stopPropagation()
    } else if (e.key === 'ArrowUp') {
      const x = e.currentTarget.parentElement?.querySelector<HTMLElement>('.continue-info')
      if (x) { x.focus(); e.preventDefault() }
    }
  }
  /** On one of the two small buttons: an arrow sideways is the other one, down (or the far side) the card again */
  const over = (other: string) => (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const box = e.currentTarget.parentElement
    const inward = e.key === (other === '.continue-x' ? 'ArrowRight' : 'ArrowLeft')
    const to = box?.querySelector<HTMLElement>(inward ? other : '.continue-play')
    if (!to) return
    to.focus()
    if (inward || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation() }
  }
  const p = it.progress
  const name = displayTitle(it.kind === 'movie' ? it.movie.name : it.series.name)
  const poster = it.kind === 'movie' ? it.movie.poster : it.series.poster
  const sub = it.kind === 'movie'
    ? (p ? `${fmtDuration(Math.max(0, p.duration - p.position))} left` : '')
    : `${it.next ? 'Next: ' : ''}S${it.episode.season}E${it.episode.episode}${p ? ` · ${fmtDuration(Math.max(0, p.duration - p.position))} left` : ''}`
  return (
    <div className="shelf-item continue-item">
      {/* Keyboard and controllers: up from the title is its Remove button, down from that is the title again */}
      <button
        className="continue-play"
        data-nav
        data-nav-id={it.kind === 'movie' ? it.movie.id : it.series.id}
        onClick={play}
        title={`${name} — ${sub}`}
        onKeyDown={onKey}
      >
        <Poster
          src={poster}
          name={name}
          fallback={() => it.kind === 'movie' ? fallbackPoster('movie', it.movie) : fallbackPoster('series', it.series)}
          prefer={it.kind === 'episode' && isWeakPoster('series', it.series)}
        />
        <span className="continue-icon"><Icon name="play" size={22} /></span>
        {p && (
          <div className="bar"><div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} /></div>
        )}
        <span className="continue-name">{name}</span>
        <small className="muted">{sub}</small>
      </button>
      <button className="ib continue-info" tabIndex={-1} onClick={page} onKeyDown={over('.continue-x')}
        aria-label={`Open the page of ${name}`}
        title={it.kind === 'movie' ? 'Open the movie’s page: its versions and cast' : 'Open the show’s page: all its episodes'}
      >
        <Icon name="info" size={14} />
      </button>
      <button className="ib continue-x" tabIndex={-1} onClick={() => backend.hideContinue(it)}
        onKeyDown={over('.continue-info')}
        aria-label={`Remove ${name} from Continue watching`}
        title="Take this off Continue watching (where you got to is kept)"><Icon name="close" size={14} /></button>
    </div>
  )
})

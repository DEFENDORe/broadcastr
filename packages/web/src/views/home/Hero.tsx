// The top of Home: the thing somebody was in the middle of, large, with the one button that goes on with it. A TV
// that is switched on to carry on with last night's film needs one press of OK for it.

import type { ContinueItem } from '@broadcastr/core/prefs'
import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { navigate, openTitle, recordingsTab } from '../../app/nav'
import { carryOn, idOf, leftOf, minutesOf, nameOf } from '../../data/continuing'
import { Icon } from '../../ui/Icon'
import { useOnTvKnown } from '../programme/OnTv'
import { useArt } from '../vod/hooks'

type Recorded = Extract<ContinueItem, { kind: 'recording' }>

export const ResumeHero = ({ it }: { it: ContinueItem }) =>
  it.kind === 'recording' ? <RecordingHero it={it} /> : <TitleHero it={it} />

function TitleHero ({ it }: { it: Exclude<ContinueItem, Recorded> }) {
  const kind = it.kind === 'movie' ? 'movie' : 'series'
  const art = useArt(kind, it.kind === 'movie' ? it.movie : it.series)
  const what = it.kind === 'movie' ? leftOf(it)
    : [`Season ${it.episode.season}, episode ${numberOf(it.episode)}`, it.episode.title, leftOf(it)]
      .filter(Boolean).join(' · ')
  return (
    <Hero it={it} name={art?.title || nameOf(it)} what={what} backdrop={art?.backdrop} plain={!!art && !art.backdrop}
      details={() => openTitle(kind, idOf(it))} />
  )
}

/** A recording has no picture of its own: TMDB may have one of what was on */
function RecordingHero ({ it }: { it: Recorded }) {
  const { recording: r } = it
  const about = useOnTvKnown({ epgKey: '', title: r.title, start: 0, stop: minutesOf(r) * 60_000 }, true)
  return (
    <Hero it={it} name={r.title} what={[r.sub, r.channelName, leftOf(it)].filter(Boolean).join(' · ')}
      backdrop={about?.backdrop} plain={about !== undefined && !about?.backdrop}
      details={() => { recordingsTab.set('recorded'); navigate('recordings') }} />
  )
}

function Hero ({ it, name, what, backdrop, plain, details }: {
  it: ContinueItem, name: string, what: string, backdrop?: string, plain: boolean, details: () => void
}) {
  const p = it.progress
  const starts = it.kind === 'episode' && it.next
  return (
    <header className={'disc-hero home-hero' + (plain ? ' plain' : '')} data-nav-group="home-hero">
      {backdrop && (
        <div
          key={backdrop} className="disc-back" aria-hidden="true"
          style={{ backgroundImage: `url("${encodeURI(backdrop)}")` }}
        />
      )}
      <div className="disc-about">
        <span className="home-kicker">{starts ? 'Next up' : 'Continue watching'}</span>
        <h2>{name}</h2>
        {what && <div className="home-what">{what}</div>}
        {p && p.duration > 0 && (
          <div className="bar home-bar">
            <div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} />
          </div>
        )}
        <div className="home-hero-acts">
          <button
            className="btn primary" data-nav data-nav-default onClick={() => carryOn(it)} title={`${name}: ${what}`}
          >
            <Icon name="play" size={16} />
            {starts ? 'Play' : 'Resume'}
          </button>
          <button className="btn ghost" data-nav onClick={details}>
            <Icon name="info" size={16} />
            {it.kind === 'recording' ? 'All recordings' : 'Details'}
          </button>
        </div>
      </div>
    </header>
  )
}

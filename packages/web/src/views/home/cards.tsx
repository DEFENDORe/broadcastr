// What the rows of Home are made of: a channel and what is on it, a show with new episodes, something booked,
// a game.

import { memo, useCallback, useRef, useState } from 'react'
import type { Game, Team } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import type { Channel, Movie, Schedule, Series } from '@broadcastr/core/types'
import { dayLabel, fmtTime, untilLabel, HOUR } from '@broadcastr/core/lib/util'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { navigate, openTitle, recordingsTab } from '../../app/nav'
import { fallbackPoster, isWeakPoster } from '../../data/art'
import { useHidden } from '../../sports/store'
import { epg, findAt } from '../../guide/epg'
import { player } from '../../player/controller'
import { playsIn, type Playing } from '../../player/whatPlays'
import { Icon } from '../../ui/Icon'
import { Logo, Poster, TeamLogo } from '../../ui/Logo'
import { PlayingMark } from '../../ui/PlayingMark'
import { LOCKED_TIP } from '../../ui/tips'
import { StreamMenu, useRanked } from '../sports/StreamMenu'
import { freshLabel } from '../vod/TitleGrid'

/** Opens full screen; leaving that comes back here, with the channel playing on in the corner */
const watch = (channel: Channel, lineup: Channel[]) => player.open({ kind: 'live', channel }, { mode: 'dock', lineup })

/** (drawn again with its row: when the guide has news, and every half minute) */
export function ChannelCard ({ ch, lineup, now, playing }: {
  ch: Channel
  /** What channel up and down go through */
  lineup: Channel[]
  now: number
  /** What plays on this channel, here or on another device */
  playing: Playing | null
}) {
  // (undefined: still on its way, which is no reason to say there is none)
  const programmes = ch.epgKey ? epg.get(ch.epgKey) : []
  const p = findAt(programmes, now)
  // (not while an earlier programme plays: the card is about the one that is on)
  const on = playing && (p ? playsIn(playing, p, now) : !playing.at) ? playing : null
  return (
    <button
      className={'home-card' + (on ? ' playing' : '')}
      data-nav
      data-nav-id={ch.id}
      onClick={() => watch(ch, lineup)}
      title={`Watch ${ch.name}${p ? `: ${p.title}, until ${fmtTime(p.stop)}` : ''}`}
    >
      <span className="home-card-top">
        <Logo src={ch.logo} name={ch.name} />
        <span className="home-card-name">
          {ch.locked && <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>}
          {ch.name}
        </span>
        {on && <PlayingMark device={on.device} />}
      </span>
      <b>{p ? p.title : programmes ? <span className="muted">No programme information</span> : '\u00a0'}</b>
      <small className="muted">{p ? `until ${fmtTime(p.stop)}` : ''}</small>
      <span className="bar">
        {p && <span style={{ width: `${((now - p.start) / (p.stop - p.start)) * 100}%` }} />}
      </span>
    </button>
  )
}

export const FreshCard = memo(function FreshCard ({ s }: { s: Series }) {
  const name = displayTitle(s.name)
  return (
    <button className="shelf-item" data-nav data-nav-id={s.id} onClick={() => openTitle('series', s.id)} title={name}>
      <Poster
        src={s.poster}
        name={name}
        fallback={() => fallbackPoster('series', s)}
        prefer={isWeakPoster('series', s)}
      />
      <span className="continue-name">{name}</span>
      <small className="muted">{freshLabel(s)}</small>
    </button>
  )
})

/** A movie or a show, as itself: its poster and its name */
export const TitleCard = memo(function TitleCard ({ kind, t }: { kind: 'movie' | 'series', t: Movie | Series }) {
  const name = displayTitle(t.name)
  return (
    <button className="shelf-item" data-nav data-nav-id={t.id} onClick={() => openTitle(kind, t.id)} title={name}>
      <Poster src={t.poster} name={name} fallback={() => fallbackPoster(kind, t)} prefer={isWeakPoster(kind, t)} />
      <span className="continue-name">{name}</span>
      <small className="muted">{t.year ?? ''}</small>
    </button>
  )
})

/** A reminder or a recording to come */
export function BookedCard ({ s, now }: { s: Schedule, now: number }) {
  const day = dayLabel(s.start, now)
  const when = s.start - now < 12 * HOUR ? untilLabel(s.start, now) : day
  return (
    <button
      className="home-card"
      data-nav
      data-nav-id={s.id}
      onClick={() => { recordingsTab.set('upcoming'); navigate('recordings') }}
      title="See everything that is set to record or to remind you"
    >
      <span className="home-card-top">
        <span className={'tag ' + s.kind}>
          {s.kind === 'remind' ? 'Reminder' : s.status === 'active' ? 'Recording' : 'Record'}
        </span>
        <span className="home-card-name">{s.start <= now ? 'On now' : when}</span>
      </span>
      <b>{s.title}</b>
      <small className="muted">{fmtTime(s.start)} – {fmtTime(s.stop)} · {s.channelName}</small>
    </button>
  )
}

function Side ({ t, score }: { t: Team, score: boolean }) {
  return (
    <span className="home-team">
      <TeamLogo team={t} />
      <span>{t.short}</span>
      {score && <b>{t.score ?? ''}</b>}
    </span>
  )
}

/** A game: being played, it opens on the stream that shows it (or the choice of them); to come, it is on Sports */
export function GameTile ({ g, options }: { g: Game, options: WatchOption[] }) {
  const hidden = useHidden()(g)
  const opts = useRanked(options)
  const [choosing, setChoosing] = useState(false)
  const tile = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => {
    setChoosing(false)
    tile.current?.focus({ preventScroll: true })
  }, [])
  const live = g.state === 'in'
  const bout = g.fights?.[0]
  const title = g.title ?? `${g.away.name} at ${g.home.name}`
  const play = (o: WatchOption) => watch(o.channel, opts.map((x) => x.channel))
  const open = () => {
    if (!live) navigate('sports')
    else if (opts.length === 1) play(opts[0])
    else setChoosing(true)
  }
  return (
    <>
      <button
        ref={tile}
        className="home-card game-tile"
        data-nav
        data-nav-id={g.id}
        onClick={open}
        title={live ? `Watch ${title}` : `${title}: remind me, record it or see where it is on`}
      >
        <span className="home-card-top">
          <span className="tag">{g.leagueName}</span>
          {live && <span className="live-tag">LIVE</span>}
          <span className="home-card-name">{live ? (hidden ? '' : g.detail) : fmtTime(g.start)}</span>
        </span>
        <Side t={bout ? bout.a : g.away} score={live && !hidden && !bout} />
        <Side t={bout ? bout.b : g.home} score={live && !hidden && !bout} />
      </button>
      {choosing && (
        <StreamMenu
          title={title} note={`${opts.length} streams`} opts={opts} live
          onPick={(o) => { close(); play(o) }} onClose={close}
        />
      )}
    </>
  )
}

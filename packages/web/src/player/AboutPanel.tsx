// What TMDB knows of what is being watched, beside the picture: a film, an episode with its show, or a programme
// on a channel that is one of TMDB's (SidePanel.tsx has the frame it shares with a game's numbers). The button for
// it is only there when there is something to show. Nothing in it takes the focus: it is to be read.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { useEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { CastMember } from '@broadcastr/core/lib/tmdb'
import { backend } from '../backend'
import { epg, findAt } from '../guide/epg'
import { isTopScope } from '../input/spatial'
import { useAsync, useEpgVersion, useNow } from '../lib/hooks'
import { PadKey } from '../ui/ButtonHints'
import { CloseX } from '../ui/CloseX'
import { Icon } from '../ui/Icon'
import { TmdbNotice } from '../ui/TmdbNotice'
import { useOnTvKnown } from '../views/programme/OnTv'
import { useArt } from '../views/vod/hooks'
import { playingGuide } from './channelGuide'
import { rewoundTo } from './position'
import { OverPage, type SideKeys } from './SidePanel'
import { usePlayer } from './state'

/** People of a cast that are listed */
const CAST = 10
/** … and in the dialog, where they are a row to scroll along */
const CAST_WIDE = 20
/** What an arrow scrolls by (px) */
const STEP = 140
/** … and along the cast */
const ALONG = 240

export interface About {
  /** What it is of: another one is another page, scrolled to its top */
  key: string
  title: string
  /** An episode's own line: "S2 E5 · The one where …" */
  sub?: string
  year?: string
  vote?: number
  certification?: string
  genres: string[]
  tagline?: string
  overview?: string
  poster?: string
  cast: CastMember[]
}

/**
 * What TMDB knows of what plays. Undefined while that is being found out (so that a panel that is open stays for
 * the next programme or episode), null when there is nothing.
 */
export function usePlayingAbout (): About | null | undefined {
  const item = usePlayer((s) => s.item)
  // A film, or the show an episode is of
  const title = item?.kind === 'movie' ? item.movie : item?.kind === 'episode' ? item.series : undefined
  const kind = item?.kind === 'episode' ? 'series' : 'movie'
  const [details, asking] = useAsync(
    () => (title ? backend.details(kind, title).catch(() => null) : Promise.resolve(null)),
    [kind, title?.id],
    null
  )
  const art = useArt(kind, title)
  // A channel: the programme that plays, live, rewound to or from the archive
  const guide = usePlayer(playingGuide)
  const rewound = usePlayer(rewoundTo)
  const now = useNow(30_000)
  useEpgVersion()
  const programme = item?.kind === 'catchup' ? item.programme
    : item?.kind === 'live' && guide ? findAt(epg.get(guide), rewound || now) : undefined
  const onTv = useOnTvKnown(programme ?? null)

  if (title) {
    if (!details) return asking ? undefined : null
    const ep = item?.kind === 'episode' ? item.episode : undefined
    return {
      key: (ep ?? title).id,
      title: details.title || title.name,
      sub: ep ? [`S${ep.season} E${numberOf(ep)}`, ep.title].filter(Boolean).join(' · ') : undefined,
      year: details.release?.slice(0, 4),
      vote: details.vote,
      certification: details.certification,
      genres: details.genres,
      tagline: ep ? undefined : details.tagline,
      overview: ep?.plot || details.overview,
      poster: art?.poster ?? title.poster,
      cast: details.cast,
    }
  }
  if (!programme) return null
  if (!onTv) return onTv
  return {
    key: `${onTv.kind}:${onTv.tmdbId}`,
    title: onTv.title,
    // (what the guide says of this showing: an episode's name, mostly)
    sub: programme.sub,
    year: onTv.year,
    vote: onTv.vote,
    certification: onTv.certification,
    genres: onTv.genres,
    tagline: onTv.tagline,
    overview: programme.desc || onTv.overview,
    poster: onTv.poster,
    cast: onTv.cast,
  }
}

/** One of the cast: a face, or the first letters of the name where there is none */
function Person ({ c }: { c: CastMember }) {
  return (
    <li title={c.character ? `${c.name} as ${c.character}` : c.name}>
      {c.photo
        ? <img src={c.photo} alt="" loading="lazy" referrerPolicy="no-referrer" />
        : <i>{c.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</i>}
      <span><b>{c.name}</b>{c.character && <small>{c.character}</small>}</span>
    </li>
  )
}

/**
 * `wide`: a dialog, with room to the sides, where the cast is a row to scroll along; the column beside the picture
 * lists them one under the other.
 */
function AboutBody ({ a, close, keys, wide }: {
  a: About, close: () => void, keys?: RefObject<SideKeys | null>, wide?: boolean
}) {
  const body = useRef<HTMLDivElement>(null)
  // (the TV layout: up and down read on, the rest is the player's as ever)
  useEffect(() => {
    if (!keys) return
    keys.current = (key) => {
      if (key !== 'ArrowUp' && key !== 'ArrowDown') return false
      body.current?.scrollBy({ top: key === 'ArrowUp' ? -STEP : STEP, behavior: 'smooth' })
      return true
    }
    return () => { keys.current = null }
  }, [keys])
  useEffect(() => { body.current?.scrollTo({ top: 0 }) }, [a.key])
  const genres = a.genres.slice(0, 3)
  return (
    <>
      <div className="ab-head">
        {a.poster && <img className="ab-poster" src={a.poster} alt="" referrerPolicy="no-referrer" />}
        <div className="ab-what">
          <h3>{a.title}</h3>
          {a.sub && <div className="ab-sub">{a.sub}</div>}
          <div className="ontv-facts">
            {a.year && <span>{a.year}</span>}
            {!!a.vote && (
              <span className="ontv-vote" title="How TMDB’s visitors rate it, out of 10">
                <Icon name="star" size={13} filled />{a.vote.toFixed(1)}
              </span>
            )}
            {a.certification && <span className="ontv-cert">{a.certification}</span>}
          </div>
          {genres.length > 0 && (
            <div className="ontv-facts">{genres.map((g) => <span key={g} className="ontv-genre">{g}</span>)}</div>
          )}
          {wide && a.tagline && <p className="ab-tagline">{a.tagline}</p>}
        </div>
        <CloseX onClose={close} />
      </div>
      <div className="ab-body" ref={body}>
        {!wide && a.tagline && <p className="ab-tagline">{a.tagline}</p>}
        {a.overview && <p className="ab-overview">{a.overview}</p>}
        {a.cast.length > 0 && (
          <>
            <h4>Cast</h4>
            <ul className={'ab-cast' + (wide ? ' along' : '')}>
              {a.cast.slice(0, wide ? CAST_WIDE : CAST).map((c) => <Person key={c.id + (c.character ?? '')} c={c} />)}
            </ul>
          </>
        )}
        <TmdbNotice className="ab-credit" />
      </div>
    </>
  )
}

/**
 * All of it as a dialog over the page: from a programme's card (views/programme/Details.tsx), and from the small
 * player on a page. Up and down read on, left and right go along the cast.
 */
export function AboutDialog ({ about, close }: { about: About, close: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.focus({ preventScroll: true })
    // Esc, B or a remote's Back closes it, and nothing behind it
    const k = (e: KeyboardEvent) => {
      const by = { ArrowUp: [0, -STEP], ArrowDown: [0, STEP], ArrowLeft: [-ALONG, 0], ArrowRight: [ALONG, 0] }[e.key]
      if ((e.key !== 'Escape' && !by) || !isTopScope(box.current)) return
      e.stopImmediatePropagation()
      e.preventDefault()
      if (!by) close()
      else if (by[0]) box.current?.querySelector('.ab-cast')?.scrollBy({ left: by[0], behavior: 'smooth' })
      else box.current?.querySelector('.ab-body')?.scrollBy({ top: by[1], behavior: 'smooth' })
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [close])
  return createPortal(
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <div
        ref={box} className="dialog about-prog ab-in" role="dialog" aria-label={`About ${about.title}`}
        tabIndex={-1} data-nav-scope
      >
        <AboutBody a={about} close={close} wide />
      </div>
    </div>,
    document.body,
  )
}

/** Beside the picture, in the big player */
export function AboutColumn ({ about, close, keys, couch }: {
  about: About, close: () => void, keys: RefObject<SideKeys | null>, couch: boolean
}) {
  return (
    <aside className="gs-side ab-side" aria-label={`About ${about.title}`}>
      <AboutBody a={about} close={close} keys={keys} />
      {couch && (
        <div className="pad-hints in-player" aria-hidden="true">
          <span className="pad-hint"><kbd className="pad-btn">▴ ▾</kbd>Scroll</span>
          <span className="pad-hint"><PadKey button="B" />Close</span>
        </div>
      )}
    </aside>
  )
}

/** The small player on a page: the dialog, over the page */
export const AboutOver = ({ about, close }: { about: About, close: () => void }) =>
  <OverPage><AboutDialog about={about} close={close} /></OverPage>

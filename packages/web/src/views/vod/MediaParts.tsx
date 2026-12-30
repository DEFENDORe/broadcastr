// Building blocks for movie & series pages: ratings, facts, cast, reviews, trailers, "more like this", people.

import { useEffect, useRef, useState, memo } from 'react'
import type { Movie, Series } from '@broadcastr/core/types'
import type { Details, Rec, Review, CastMember, Person } from '@broadcastr/core/lib/tmdb'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { backend } from '../../backend'
import type { Art } from '@broadcastr/core/lib/artInfo'
import { useCouch } from '../../input/couch'
import { isTopScope } from '../../input/onPage'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { alike } from '../../lib/alike'
import { openTitle } from '../../app/nav'
import { Icon } from '../../ui/Icon'
import { TmdbNotice } from '../../ui/TmdbNotice'
import { canOpenLinks } from '../../shell/shell'
import { Poster } from '../../ui/Logo'
import { CloseX } from '../../ui/CloseX'

/** TMDB details for a library item (null while loading / when TMDB is off). */
export function useDetails (kind: 'movie' | 'series', item: Movie | Series | undefined) {
  const [d, setD] = useState<{ id: string, d: Details | null } | null>(null)
  const version = useDataVersion('art', 'matches')
  useEffect(() => {
    if (!item || !backend.tmdbOn()) return
    let live = true
    backend.details(kind, item).then((x) => {
      const now = { id: item.id, d: x }
      if (live) setD((was) => (alike(was, now) ? was : now))
    }).catch(() => undefined)
    return () => { live = false }
  }, [item?.id, version]) // eslint-disable-line react-hooks/exhaustive-deps
  return d && item && d.id === item.id ? d.d : null
}

const fmtVotes = (n?: number) => !n ? '' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)
const fmtRuntime = (m: number) => m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`
const fmtMoney = (n: number) => n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : `$${Math.round(n / 1e6)}M`
const langName = (code?: string) => {
  try {
    return code ? new Intl.DisplayNames([navigator.language], { type: 'language' }).of(code) : undefined
  } catch {
    return code
  }
}
const dateStr = (d?: string) =>
  d
    ? new Date(d + (d.length === 10 ? 'T12:00:00' : '')).toLocaleDateString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
    : ''

/** Title block: tagline, certification, year · runtime · genres, ratings */
export function TitleMeta ({ item, art, d, extra }: {
  item: Movie | Series
  art: Art | null
  d: Details | null
  extra?: string[]
}) {
  const year = item.year || art?.year || d?.release?.slice(0, 4)
  const runtime = d?.runtime || art?.runtime
  const genres = d?.genres.length ? d.genres.slice(0, 3).join(', ') : (art?.genre || item.group)
  const own = isOwnSource(item.sourceId)
  // (only what whoever has the title says itself: of a title TMDB knows, what is kept is TMDB's, and there already)
  const provider = item.rating || (art?.tmdbId ? undefined : art?.rating)
  return (
    <>
      {d?.tagline && <p className="tagline">{d.tagline}</p>}
      <div className="hero-meta title-meta">
        {d?.certification && <span className="cert">{d.certification}</span>}
        {[year, runtime ? fmtRuntime(runtime) : '', genres, ...(extra ?? [])].filter(Boolean).join(' · ')}
      </div>
      <div className="ratings">
        {d?.vote
          ? (
            <span className="rating tmdb" title={`${d.votes ?? 0} votes on TMDB`}>
              <b>{d.vote.toFixed(1)}</b>
              <small>/10 TMDB{d.votes ? ` · ${fmtVotes(d.votes)} votes` : ''}</small>
            </span>
          )
          : null}
        {provider
          ? (
            <span className="rating" title={own ? 'The rating kept with your own copy' : 'Rating from your provider'}>
              <b>★ {(+provider).toFixed(1)}</b>
              <small>{own ? 'your library' : 'provider'}</small>
            </span>
          )
          : null}
        {d?.imdb && canOpenLinks && (
          <a
            className="rating link"
            href={`https://www.imdb.com/title/${d.imdb}/`}
            target="_blank"
            rel="noreferrer noopener"
          >
            <b>IMDb</b>
            <small>open ↗</small>
          </a>
        )}
      </div>
    </>
  )
}

/** Facts list: director/creators, writers, release, status, language, money, networks, companies */
export function Facts ({ art, d }: { art: Art | null, d: Details | null }) {
  const rows: [string, string][] = []
  const by = (job: string) => d?.crew.filter((c) => c.job === job).map((c) => c.name).join(', ')
  const creators = by('Creator')
  const director = by('Director') || art?.director
  const writers = [by('Screenplay'), by('Writer'), by('Novel')].filter(Boolean).join(', ')
  if (creators) rows.push(['Created by', creators])
  if (director) rows.push(['Director', director])
  if (writers) rows.push(['Writers', writers])
  if (!d?.cast.length && art?.cast) rows.push(['Cast', art.cast.split(/\s*,\s*/).slice(0, 8).join(', ')])
  if (d?.release) rows.push([d.kind === 'series' ? 'First aired' : 'Released', dateStr(d.release)])
  if (d?.seasons) rows.push(['Seasons', `${d.seasons}${d.episodes ? ` (${d.episodes} episodes)` : ''}`])
  if (d?.status && d.status !== 'Released') rows.push(['Status', d.status])
  if (d?.networks.length) rows.push(['Network', d.networks.join(', ')])
  if (d?.language && d.language !== 'en') rows.push(['Language', langName(d.language) ?? d.language])
  if (d?.originalTitle) rows.push(['Original title', d.originalTitle])
  if (d?.budget) rows.push(['Budget', fmtMoney(d.budget)])
  if (d?.revenue) rows.push(['Box office', fmtMoney(d.revenue)])
  if (d?.companies.length) rows.push(['Studio', d.companies.join(', ')])
  if (!rows.length) return null
  return (
    <dl className="credits facts">
      {rows.map(([k, v]) => <div key={k} className="fact"><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  )
}

export function CastRow ({ cast, onPerson }: { cast: CastMember[], onPerson: (id: number) => void }) {
  if (!cast.length) return null
  return (
    <section className="media-section">
      <h3>Cast</h3>
      <div className="cast-row">
        {cast.map((c) => (
          <button
            title={`${c.name}: what else of theirs is in your library`}
            key={c.id + (c.character ?? '')}
            className="cast"
            data-nav
            onClick={() => onPerson(c.id)}
          >
            <span className="cast-photo">
              {c.photo
                ? <img src={c.photo} alt="" loading="lazy" referrerPolicy="no-referrer" />
                : <span>{c.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>}
            </span>
            <span className="cast-name">{c.name}</span>
            {c.character && <small className="muted">{c.character}</small>}
          </button>
        ))}
      </div>
    </section>
  )
}

export function Videos ({ d, onPlay }: { d: Details | null, onPlay: (key: string) => void }) {
  if (!d || d.videos.length < 2) return null
  return (
    <section className="media-section">
      <h3>Videos</h3>
      <div className="video-row">
        {d.videos.map((v) => (
          <button
            title="Play this video (from YouTube)"
            key={v.key}
            className="video-card"
            data-nav
            onClick={() => onPlay(v.key)}
          >
            <span className="video-thumb">
              <img
                src={`https://i.ytimg.com/vi/${v.key}/mqdefault.jpg`}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
              />
              <Icon name="play" size={26} />
            </span>
            <span className="video-name">{v.name}</span>
            <small className="muted">{v.type}</small>
          </button>
        ))}
      </div>
    </section>
  )
}

const ReviewCard = memo(function ReviewCard ({ r }: { r: Review }) {
  const [open, setOpen] = useState(false)
  const long = r.content.length > 420
  return (
    <div className="review">
      <div className="review-head">
        <span className="review-avatar">{r.author[0]?.toUpperCase()}</span>
        <b>{r.author}</b>
        {r.rating !== undefined && r.rating !== null && <span className="review-rating">★ {r.rating}/10</span>}
        <span className="grow" />
        {r.date && <small className="muted">{dateStr(r.date.slice(0, 10))}</small>}
      </div>
      <p className={'review-body' + (open ? ' open' : '')}>
        {open || !long ? r.content : r.content.slice(0, 420).replace(/\s+\S*$/, '') + '…'}
      </p>
      <div className="row">
        {long && (
          <button className="link-btn small" onClick={() => setOpen((v) => !v)}>
            {open ? 'Show less' : 'Read more'}
          </button>
        )}
        {r.url && canOpenLinks && (
          <a className="link-btn small" href={r.url} target="_blank" rel="noreferrer noopener">On TMDB ↗</a>
        )}
      </div>
    </div>
  )
})

export function Reviews ({ reviews }: { reviews: Review[] }) {
  if (!reviews.length) return null
  return (
    <section className="media-section">
      <h3>Reviews <span className="muted">{reviews.length}</span></h3>
      <div className="reviews">{reviews.map((r, i) => <ReviewCard key={i} r={r} />)}</div>
    </section>
  )
}

/** Posters of TMDB titles; ones in your library open their page, others are dimmed. */
export function RecRow ({ title, recs }: { title: string, recs: Rec[] }) {
  // (one that is added while this is on the page can be opened from then on)
  const here = useDataVersion('movies', 'series', 'sources', 'matches')
  // (by what they are: without any, the list is another empty one each time the page is drawn)
  const [map] = useAsync(
    () => (recs.length ? backend.inLibrary(recs) : Promise.resolve(new Map<number, string>())),
    [recs.map((r) => r.kind + r.tmdbId).join(), here],
    new Map<number, string>()
  )
  const couch = useCouch()
  if (!recs.length) return null
  const sorted = [...recs].sort((a, b) => (map.has(b.tmdbId) ? 1 : 0) - (map.has(a.tmdbId) ? 1 : 0))
  const have = recs.filter((r) => map.has(r.tmdbId)).length
  return (
    <section className="media-section">
      <h3>{title} {have > 0 && <span className="muted small">· {have} in your library</span>}</h3>
      <div className="shelf-row rec-row">
        {sorted.map((r) => {
          const id = map.get(r.tmdbId)
          return (
            <button
              key={r.kind + r.tmdbId}
              className={'shelf-item rec' + (id ? ' have' : ' missing')}
              data-nav={id ? true : undefined}
              disabled={!id}
              title={id
                ? `${r.title} is in your library: open it`
                : `${r.title} isn't in your library, so it can't be played here`}
              onClick={() => { if (id) openTitle(r.kind, id) }}
            >
              <Poster src={r.poster} name={r.title} />
              <span>{r.title}</span>
              <small className="muted">
                {[r.year, r.vote ? '★ ' + r.vote.toFixed(1) : ''].filter(Boolean).join(' · ')}
                {/* (on a TV there was no room for it: every card said "▶ in li…". The frame round it says so.) */}
                {id && !couch ? ' · ▶ in library' : ''}
              </small>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function TrailerDialog ({ videoKey, onClose }: { videoKey: string, onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopScope(box.current)) { e.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} className="trailer-box" data-nav-scope>
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoKey}?autoplay=1&rel=0`}
          title="Trailer"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="strict-origin-when-cross-origin"
        />
        <button title="Close the video" className="ib trailer-close" onClick={onClose} aria-label="Close">
          <Icon name="close" />
        </button>
      </div>
    </div>
  )
}

export function PersonDialog ({ id, onClose }: { id: number, onClose: () => void }) {
  const here = useDataVersion('movies', 'series', 'sources', 'matches')
  const [p, loading] = useAsync(() => backend.person(id), [id], null as Person | null)
  const [map] = useAsync(
    () => p ? backend.inLibrary(p.credits) : Promise.resolve(new Map<number, string>()),
    [p, here],
    new Map<number, string>()
  )
  const [bioOpen, setBioOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopScope(box.current)) { e.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  const inLib = p ? p.credits.filter((c) => map.has(c.tmdbId)) : []
  const known = p ? p.credits.filter((c) => !map.has(c.tmdbId)).slice(0, 16) : []
  const age = p?.born
    ? Math.floor(((p.died ? Date.parse(p.died) : Date.now()) - Date.parse(p.born)) / (365.25 * 86400_000))
    : undefined
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} className="dialog person-dialog" data-nav-scope>
        <CloseX onClose={onClose} />
        {!p ? (loading
          ? <div className="spinner inline" />
          : <p className="muted">TMDB has nothing on this person right now. Try again later.</p>
        ) : (
          <>
            <div className="person-head">
              <span className="person-photo">
                {p.photo ? <img src={p.photo} alt="" referrerPolicy="no-referrer" /> : null}
              </span>
              <div>
                <h2>{p.name}</h2>
                <div className="muted small">
                  {[
                    p.dept,
                    p.born ? `Born ${dateStr(p.born)}${age !== undefined && !p.died ? ` (${age})` : ''}` : '',
                    p.died ? `Died ${dateStr(p.died)} (${age})` : '',
                    p.place,
                  ].filter(Boolean).join(' · ')}
                </div>
                {p.imdb && canOpenLinks && (
                  <a
                    className="link-btn small"
                    href={`https://www.imdb.com/name/${p.imdb}/`}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    IMDb ↗
                  </a>
                )}
              </div>
            </div>
            {p.bio && (
              <p className={'person-bio' + (bioOpen ? ' open' : '')} onClick={() => setBioOpen((v) => !v)}>{p.bio}</p>
            )}
            {inLib.length > 0 && (
              <CreditGrid title={`In your library (${inLib.length})`} list={inLib} map={map} onOpen={onClose} />
            )}
            {known.length > 0 && <CreditGrid title="Known for" list={known} map={map} onOpen={onClose} />}
          </>
        )}
        <div className="row end"><button className="btn ghost" onClick={onClose}>Close</button></div>
      </div>
    </div>
  )
}

function CreditGrid ({ title, list, map, onOpen }: {
  title: string
  list: Person['credits']
  map: Map<number, string>
  onOpen: () => void
}) {
  return (
    <>
      <h3>{title}</h3>
      <div className="credit-grid">
        {list.map((c) => {
          const id = map.get(c.tmdbId)
          return (
            <button
              key={c.kind + c.tmdbId}
              className={'shelf-item rec' + (id ? ' have' : ' missing')}
              disabled={!id}
              data-nav={id ? true : undefined}
              onClick={() => { if (id) { onOpen(); openTitle(c.kind, id) } }}
            >
              <Poster src={c.poster} name={c.title} />
              <span>{c.title}</span>
              <small className="muted">{[c.year, c.character || c.job].filter(Boolean).join(' · ')}</small>
            </button>
          )
        })}
      </div>
    </>
  )
}

export const TmdbCredit = ({ d }: { d: Details | null }) => d ? <TmdbNotice className="tmdb-credit" /> : null

// What TMDB knows of a programme that is on TV, where a programme is looked at: its poster, the year, who is in
// it. Asked only for the programme somebody stays on, and only for what may be a film or a show. Nothing here
// takes the focus: it is to be read, and what can be done with the programme is below it.

import { useEffect, useState } from 'react'
import type { Programme } from '@broadcastr/core/types'
import type { OnTv } from '@broadcastr/core/lib/tmdb'
import { backend } from '../../backend'
import { useApp } from '../../app/state'
import { Icon } from '../../ui/Icon'
import { TmdbNotice } from '../../ui/TmdbNotice'

/** A programme only passed on the way to another isn't asked about (ms) */
const STAYED = 450
/** Answers kept in the page */
const MOST = 300
/** What a guide says these are is nothing TMDB has a poster for */
const NOT_THESE = new Set(['sports', 'news', 'music'])

const answers = new Map<string, OnTv | null>()
const asked = new Map<string, Promise<OnTv | null>>()

const minutesOf = (p: Programme) => Math.round((p.stop - p.start) / 60_000)
/** (a film and the show of its name are told apart by how long they are: as the server does) */
const keyOf = (p: Programme) => `${minutesOf(p) >= 75 ? 'm' : 't'}|${p.title}`

function ask (p: Programme): Promise<OnTv | null> {
  const key = keyOf(p)
  let going = asked.get(key)
  if (!going) {
    going = backend.onTv(p.title, minutesOf(p)).then((a) => {
      if (answers.size >= MOST) answers.delete(answers.keys().next().value as string)
      answers.set(key, a)
      return a
    }).catch(() => null).finally(() => asked.delete(key))
    asked.set(key, going)
  }
  return going
}

/** What TMDB knows of this programme, once it does: nothing while it is asked, and nothing if it knows none */
export const useOnTv = (p: Programme | undefined | null): OnTv | null => useOnTvKnown(p) ?? null

/**
 * The same, told apart: undefined while it is asked, null when TMDB knows none (or it isn't that kind of thing).
 * `now`: asked at once, as somebody opened this programme and isn't passing it.
 */
export function useOnTvKnown (p: Programme | undefined | null, now = false): OnTv | null | undefined {
  const on = useApp((s) => s.tmdb)
  const wanted = on && p && p.title && !NOT_THESE.has(p.genre ?? '') ? p : null
  const key = wanted ? keyOf(wanted) : ''
  const [got, setGot] = useState<{ key: string, about: OnTv | null } | null>(null)
  useEffect(() => {
    if (!wanted || answers.has(key)) return
    let live = true
    const t = setTimeout(() => {
      void ask(wanted).then((about) => { if (live) setGot({ key, about }) })
    }, now ? 0 : STAYED)
    return () => { live = false; clearTimeout(t) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return null
  if (answers.has(key)) return answers.get(key)
  return got?.key === key ? got.about : undefined
}

export function OnTvPoster ({ about, className = '' }: { about: OnTv | null, className?: string }) {
  if (!about?.poster) return null
  return (
    <img
      className={'ontv-poster ' + className} src={about.poster} alt={`Poster of ${about.title}`}
      loading="lazy" referrerPolicy="no-referrer"
    />
  )
}

/**
 * Where the poster, the marks and the names will be, while TMDB is asked: a card that has them grows by a good
 * deal, and without these it did so under the pointer, a moment after it opened.
 */
export const OnTvPosterWaiting = ({ className = '' }: { className?: string }) =>
  <div className={'ontv-poster ontv-wait-poster skel skel-box ' + className} aria-hidden="true" />
export const OnTvFactsWaiting = () => (
  <div className="ontv-facts ontv-wait skel-box" aria-hidden="true">
    <i className="skel" /><i className="skel" /><i className="skel wide" />
  </div>
)
export const OnTvCastWaiting = () => (
  <div className="ontv-more ontv-wait skel-box" aria-hidden="true">
    <i className="skel line" /><i className="skel line short" />
  </div>
)

/** The year, how it is rated, for what age, and what kind of thing it is: one line of small marks */
export function OnTvFacts ({ about }: { about: OnTv | null }) {
  if (!about) return null
  const genres = about.genres.slice(0, 3)
  if (!about.year && !about.vote && !about.certification && !genres.length) return null
  return (
    <div className="ontv-facts">
      {about.year && <span>{about.year}</span>}
      {!!about.vote && (
        <span className="ontv-vote" title="How TMDB’s visitors rate it, out of 10">
          <Icon name="star" size={13} filled />{about.vote.toFixed(1)}
        </span>
      )}
      {about.certification && <span className="ontv-cert">{about.certification}</span>}
      {genres.map((g) => <span key={g} className="ontv-genre">{g}</span>)}
    </div>
  )
}

/** A wide picture of it, faded, behind what is said of the programme */
export function OnTvBackdrop ({ about }: { about: OnTv | null }) {
  if (!about?.backdrop) return null
  const picture = `url("${encodeURI(about.backdrop)}")`
  return <div className="ontv-backdrop" aria-hidden style={{ backgroundImage: picture }} />
}

/** Who is in it: a face and a name each, as many as fit on one line */
export function OnTvPeople ({ about, most = 6 }: { about: OnTv | null, most?: number }) {
  if (!about?.cast.length) return null
  return (
    <div className="ontv-people" aria-label="Cast">
      {about.cast.slice(0, most).map((c) => (
        <span key={c.id + (c.character ?? '')} title={c.character ? `${c.name} as ${c.character}` : c.name}>
          {c.photo
            ? <img src={c.photo} alt="" loading="lazy" referrerPolicy="no-referrer" />
            : <i>{c.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</i>}
          {c.name}
        </span>
      ))}
    </div>
  )
}

/** Names in the one line of who is in it */
const NAMES = 4

/**
 * Who is in it, in one line of names, and where all of this comes from. Their pictures and parts are in the
 * details (Details.tsx): a card of things to do is no place for a row of faces.
 */
export function OnTvCast ({ about }: { about: OnTv | null }) {
  if (!about) return null
  return (
    <div className="ontv-more">
      {about.cast.length > 0 && (
        <div className="ontv-with">With {about.cast.slice(0, NAMES).map((c) => c.name).join(', ')}</div>
      )}
      <TmdbNotice className="ontv-credit" />
    </div>
  )
}

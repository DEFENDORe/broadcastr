// Movies and Series as a media centre: rows to wander along, not a list to look through. A row for what was left
// unfinished, what is watched this week, what is new, what is watched most on each streaming service, your own
// folders, and each genre, of the titles there are here (the server makes them: data/discover.ts), under a picture
// of one of them. Each row is the beginning of a group: its heading, and the tile at its end, open the whole of it
// as the list it is; the genres are a line of their own to pick from as well.
//
// With a keyboard, a controller or a remote the picture at the top is of whatever the highlight is on, so a title
// says what it is before it is opened. With a mouse it stays what it was: the first of what is watched most.

import { memo, startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DiscoverRow } from '@broadcastr/core/lib/discover'
import type { ContinueItem } from '@broadcastr/core/prefs'
import type { Movie, Series } from '@broadcastr/core/types'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { openTitle } from '../../app/nav'
import { useCouch } from '../../input/couch'
import { keysMode } from '../../input/mode'
import { lastInGroup } from '../../input/whereYouWere'
import { useLight } from '../../lib/light'
import { ContinueShelf } from '../../ui/ContinueRow'
import { Icon } from '../../ui/Icon'
import { TmdbNotice } from '../../ui/TmdbNotice'
import { PosterSkeleton, Skeleton } from '../../ui/Skeleton'
import { TitleCard } from '../home/cards'
import { useArt } from './hooks'

type Title = Movie | Series
type Row = DiscoverRow<Title>

/** The highlight has to rest on a title this long before the picture at the top is of it (ms) */
const RESTS = 260
/** Rows and titles on a device that is slow at drawing */
const LIGHT_ROWS = 8
const LIGHT_TITLES = 12
/** So many rows are drawn at once, and as many with each step after that: all thirty took a slow TV two seconds */
const AT_ONCE = 4

export function Discover ({ kind, rows, resume, onAll }: {
  kind: 'movie' | 'series'
  /** null: on their way */
  rows: Row[] | null
  /** What was left unfinished */
  resume: ContinueItem[]
  /** The whole of a row's group, as a list */
  onAll: (row: Row) => void
}) {
  const light = useLight()
  const shown = useMemo(
    () => (light ? rows?.slice(0, LIGHT_ROWS).map((r) => ({ ...r, items: r.items.slice(0, LIGHT_TITLES) })) : rows),
    [rows, light]
  )
  // (every genre there is, also those a slow device has no row for)
  const genres = useMemo(() => (rows ?? []).filter((r) => r.key.includes(':genre:')), [rows])
  const charts = !!rows?.some((r) => r.key.includes(':on:'))
  const byId = useMemo(() => {
    const m = new Map<string, Title>()
    for (const r of shown ?? []) for (const x of r.items) m.set(x.id, x)
    return m
  }, [shown])
  const [lit, setLit] = useState<Title | null>(null)
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(resting.current), [])
  // (down to the row the highlight was on, or coming back from a title there would be nothing to come back to)
  const was = useMemo(() => (shown ?? []).reduce((at, r, i) => (lastInGroup('disc-' + r.key) ? i : at), -1), [shown])
  const [steps, setSteps] = useState(1)
  const drawn = Math.max(steps * AT_ONCE, was + 2)
  const more = !!shown && drawn < shown.length
  useEffect(() => {
    if (!more) return
    const t = setTimeout(() => startTransition(() => setSteps((n) => Math.max(n, Math.ceil(drawn / AT_ONCE)) + 1)), 50)
    return () => clearTimeout(t)
  }, [more, drawn])
  if (!shown) return <DiscoverSkeleton />
  const first = shown[0]?.items[0]
  const featured = (lit && byId.get(lit.id)) || first
  return (
    <div
      className="discover"
      onFocusCapture={(e) => {
        // (only where a highlight shows what is meant: a click's focus says nothing)
        if (!keysMode()) return
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-nav-id]')?.dataset.navId
        const title = id ? byId.get(id) : undefined
        clearTimeout(resting.current)
        if (title) resting.current = setTimeout(() => setLit(title), RESTS)
      }}
    >
      {featured && <Featured kind={kind} title={featured} />}
      {genres.length > 0 && (
        <div className="disc-genres" data-nav-top data-nav-group="disc-genres" role="group" aria-label="Genres">
          {genres.map((g) => (
            <button
              key={g.key} className="chip" data-nav data-nav-id={g.key}
              onClick={() => onAll(g)} title={`All ${g.name}`}
            >
              {g.name}
            </button>
          ))}
        </div>
      )}
      <div className="disc-rows" data-nav-default>
        {resume.length > 0 && <div data-nav-top><ContinueShelf items={resume} /></div>}
        {shown.slice(0, drawn).map((row, i) => (
          <Strip key={row.key} kind={kind} row={row} onAll={onAll} top={i === 0 && !resume.length} />
        ))}
      </div>
      <footer className="disc-credit">
        <TmdbNotice />
        {charts && <p className="muted small">What is popular on each streaming service: JustWatch, by way of TMDB.</p>}
      </footer>
    </div>
  )
}

/** The picture at the top: one title, with what it is about */
export function Featured ({ kind, title, stop }: {
  kind: 'movie' | 'series', title: Title
  /** It has its button in the TV layout too: on Home nothing else leads to it from there */
  stop?: boolean
}) {
  const couch = useCouch()
  const art = useArt(kind, title)
  // (the picture of the last one stays until this one's is known, so nothing blinks while the highlight moves)
  const last = useRef<string | undefined>(undefined)
  if (art) last.current = art.backdrop
  const backdrop = art ? art.backdrop : last.current
  const name = art?.title || displayTitle(title.name)
  const year = art?.year ?? title.year
  const genres = art?.genre?.split(',').slice(0, 3).map((g) => g.trim()).filter(Boolean) ?? []
  return (
    <header className={'disc-hero' + (art && !backdrop ? ' plain' : '')}>
      {backdrop && (
        <div
          key={backdrop} className="disc-back" aria-hidden="true"
          style={{ backgroundImage: `url("${encodeURI(backdrop)}")` }}
        />
      )}
      <div className="disc-about">
        <h2>{name}</h2>
        <div className="ontv-facts">
          {year && <span>{year}</span>}
          {!!art?.rating && (
            <span className="ontv-vote" title="How TMDB’s visitors rate it, out of 10">
              <Icon name="star" size={13} filled />{art.rating.toFixed(1)}
            </span>
          )}
          {genres.map((g) => <span key={g} className="ontv-genre">{g}</span>)}
        </div>
        {art?.plot && <p>{art.plot}</p>}
        {/* (with a controller OK on the title itself opens it: a button up here would be a stop on every way down) */}
        {(!couch || stop) && (
          <button
            className="btn primary" data-nav onClick={() => openTitle(kind, title.id)}
            title={`Open ${name}: play it, its ${kind === 'movie' ? 'versions and cast' : 'seasons and episodes'}`}
          >
            <Icon name={kind === 'movie' ? 'play' : 'list'} size={16} />
            {kind === 'movie' ? 'Watch' : 'Episodes'}
          </button>
        )}
      </div>
    </header>
  )
}

/**
 * A row to scroll along. A mouse has no way along one but a scrollbar, so it gets an arrow at each end that there
 * is more beyond, which pages through it; they are no stop for the arrows of a keyboard or a controller.
 */
export function ScrollRow ({ group, count, children }: {
  /** The name it goes by for keyboard and controller navigation */
  group: string
  /** How many things are in it: looked at again when that changes */
  count: number
  children: ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [ends, setEnds] = useState({ left: false, right: false })
  const look = () => {
    const el = strip.current
    if (!el) return
    const left = el.scrollLeft > 4
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setEnds((e) => (e.left === left && e.right === right ? e : { left, right }))
  }
  useEffect(() => {
    look()
    const el = strip.current
    if (!el) return
    const sizes = new ResizeObserver(look)
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [count])
  const page = (by: -1 | 1) => {
    const el = strip.current
    el?.scrollBy({ left: by * Math.max(200, el.clientWidth - 160), behavior: 'smooth' })
  }
  return (
    <div className="disc-strip">
      <div className="shelf-row" ref={strip} onScroll={look} data-nav-group={group}>{children}</div>
      {ends.left && (
        <button className="disc-page prev" tabIndex={-1} aria-hidden="true" onClick={() => page(-1)}>
          <Icon name="left" size={22} />
        </button>
      )}
      {ends.right && (
        <button className="disc-page next" tabIndex={-1} aria-hidden="true" onClick={() => page(1)}>
          <Icon name="right" size={22} />
        </button>
      )}
    </div>
  )
}

/** One row: its name, which opens the whole of it, and its titles to scroll along */
const Strip = memo(function Strip ({ kind, row, onAll, top }: {
  kind: 'movie' | 'series', row: Row, onAll: (row: Row) => void
  /** The first one: the picture above stays in sight with it */
  top: boolean
}) {
  return (
    <section className="shelf disc-row" data-nav-top={top || undefined}>
      <h3>
        <button tabIndex={-1} onClick={() => onAll(row)} title={`All of ${row.name}, as a list`}>
          {row.name}<Icon name="right" size={14} />
        </button>
      </h3>
      <ScrollRow group={'disc-' + row.key} count={row.items.length}>
        {row.items.map((t) => <TitleCard key={t.id} kind={kind} t={t} />)}
        {row.more && (
          <button className="shelf-item disc-all" data-nav onClick={() => onAll(row)} title={`All of ${row.name}`}>
            <span className="poster"><Icon name="right" size={26} /></span>
            <span className="continue-name">See all</span>
            <small className="muted">{row.name}</small>
          </button>
        )}
      </ScrollRow>
    </section>
  )
})

const many = (n: number) => Array.from({ length: n }, (_, i) => i)

function DiscoverSkeleton () {
  return (
    <Skeleton className="discover">
      <div className="disc-hero"><div className="skel disc-hero-skel" /></div>
      <div className="disc-rows">
        {many(3).map((i) => (
          <div key={i} className="shelf disc-row">
            <div className="skel skel-heading" />
            <div className="skel-row">{many(10).map((j) => <PosterSkeleton key={j} />)}</div>
          </div>
        ))}
      </div>
    </Skeleton>
  )
}

// Search: channels, movies, shows, and what is on TV.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keysMode, padMode } from '../input/mode'
import { openKeyboard } from '../input/keyboard'
import { fallbackPoster, isWeakPoster } from '../data/art'
import { search, searchProgrammes } from '../data/queries'
import { forgetSearches, recentSearches, rememberSearch } from '../data/searches'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { ProgrammeHit } from '../backend/types'
import { openProgramme } from './programme/store'
import { fmtTime } from '@broadcastr/core/lib/util'
import { GameBadge } from './programme/ProgrammeActions'
import { useAsync } from '../lib/hooks'
import { Icon } from '../ui/Icon'
import { Logo, Poster } from '../ui/Logo'
import { SearchField } from '../ui/SearchField'
import { player } from '../player/controller'
import { navigate, openTitle } from '../app/nav'
import { useApp } from '../app/state'

type Results = Awaited<ReturnType<typeof search>>
const NO_RESULTS = { channels: [], movies: [], series: [] } as Results

/** How many channels and programmes are shown at first, so that each kind of result is in sight */
const CHANNELS_FIRST = 6
const PROGRAMMES_FIRST = 8

/** A kind of result: the first few, and a button for the others */
function Found<T> ({ title, what, list, first, className, children }: {
  title: string
  /** What they are, for the button: "channels" */
  what: string
  list: T[]
  first: number
  className: string
  children: (item: T) => ReactNode
}) {
  const [all, setAll] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  if (!list.length) return null
  // (one more than fits: it may as well take the button's place)
  const shown = all || list.length <= first + 1 ? list : list.slice(0, first)
  return (
    <section>
      <h3>{title}</h3>
      <div className={className} ref={box}>{shown.map(children)}</div>
      {shown.length < list.length && (
        <button
          className="btn ghost small show-all"
          onClick={() => {
            setAll(true)
            // The button goes: with a keyboard or controller, on to the first of those it brought
            if (keysMode()) requestAnimationFrame(() => (box.current?.children[first] as HTMLElement)?.focus())
          }}
        >
          Show all {list.length} {what}
        </button>
      )}
    </section>
  )
}

export function SearchView () {
  const [q, setQ] = useState(() => sessionStorage.getItem('broadcastr.q') || '')
  // Search once typing pauses, not on every letter (each search is two requests the server works through)
  const [dq, setDq] = useState(q)
  useEffect(() => { const t = setTimeout(() => setDq(q), q ? 220 : 0); return () => clearTimeout(t) }, [q])
  const input = useRef<HTMLInputElement>(null)
  // What was searched for before, on this device: a word is long to type on a TV
  const profile = useApp((s) => s.user?.id) ?? ''
  const [recent, setRecent] = useState(() => recentSearches(profile))
  const remember = () => setRecent(rememberSearch(profile, q))
  useEffect(() => {
    const box = input.current
    box?.focus()
    // With a controller and nothing searched for yet, what you came for is the keyboard: unless there are
    // earlier searches to pick from, which are a press away from it
    if (padMode() && box && !box.value && !recentSearches(profile).length) openKeyboard(box)
  }, [])
  // A search counts once it is finished: Enter, or Done on our keyboard (which says so with a change that no
  // browser made), or something found by it is opened (below)
  useEffect(() => {
    const box = input.current
    if (!box) return
    const done = (e: Event) => { if (!e.isTrusted) remember() }
    const enter = (e: KeyboardEvent) => { if (e.key === 'Enter') remember() }
    box.addEventListener('change', done)
    box.addEventListener('keydown', enter)
    return () => { box.removeEventListener('change', done); box.removeEventListener('keydown', enter) }
  })
  useEffect(() => { sessionStorage.setItem('broadcastr.q', q) }, [q])
  // (the server answers nothing for a letter or two, so don't ask)
  const term = dq.trim()
  const [res, loading] = useAsync(
    () => (term.length >= 2 ? search(term) : Promise.resolve(NO_RESULTS)),
    [term],
    NO_RESULTS
  )
  const [onTv, tvLoading] = useAsync(
    () => (term.length >= 3 ? searchProgrammes(term) : Promise.resolve([] as ProgrammeHit[])),
    [term],
    [] as ProgrammeHit[]
  )
  const empty = dq.trim().length >= 2
    && !loading
    && !tvLoading
    && !res.channels.length
    && !res.movies.length
    && !res.series.length
    && !onTv.length
  const now = Date.now()

  return (
    <div
      className="search-view"
      onClickCapture={(e) => { if ((e.target as Element).closest('section:not(.searched) [data-nav]')) remember() }}
    >
      <SearchField
        ref={input}
        size="big"
        value={q}
        onChange={setQ}
        placeholder="Search channels, TV programmes, movies and series"
        label="Search"
        extra={loading ? <div className="spinner inline" /> : undefined}
      />
      {empty && <p className="muted pad">No matches for “{dq}”.</p>}
      {!q.trim() && recent.length > 0 && (
        <section className="searched">
          <h3>Recent searches</h3>
          <div className="searched-list">
            {recent.map((r) => (
              <button
                key={r}
                className="chip"
                data-nav
                title={`Search for ${r} again`}
                onClick={() => { setQ(r); input.current?.focus() }}
              >
                <Icon name="clock" size={16} /><span>{r}</span>
              </button>
            ))}
            <button
              className="btn ghost small"
              onClick={() => { forgetSearches(profile); setRecent([]); input.current?.focus() }}
            >
              Clear history
            </button>
          </div>
        </section>
      )}
      <Found
        key={'channels ' + term}
        title="Channels"
        what="channels"
        list={res.channels}
        first={CHANNELS_FIRST}
        className="result-chips"
      >
        {(c) => (
          <button
            title={`Watch ${c.name} now`}
            key={c.id}
            className="chip"
            data-nav
            onClick={() => {
              player.play({ kind: 'live', channel: c }, { mode: 'dock', lineup: res.channels })
              navigate('live')
            }}
          >
            <Logo src={c.logo} name={c.name} /><span>{c.name}</span><small className="muted">{c.group}</small>
          </button>
        )}
      </Found>
      <Found
        key={'programmes ' + term}
        title="On TV"
        what="programmes"
        list={onTv}
        first={PROGRAMMES_FIRST}
        className="tv-hits"
      >
        {({ p, channels }) => {
          const live = p.start <= now
          const ch = channels[0]
          return (
            <button
              title={live ? 'On now: watch it' : 'Coming up: open it to set a reminder or record it'}
              key={p.epgKey + p.start}
              className="tv-hit"
              data-nav
              onClick={() => {
                if (live) {
                  player.play({ kind: 'live', channel: ch }, { mode: 'dock', lineup: channels })
                  navigate('live')
                }
                else openProgramme(ch, { start: p.start, stop: p.stop, p }, channels, null)
              }}
            >
              <Logo src={ch.logo} name={ch.name} />
              <div className="tv-hit-text">
                <div className="tv-hit-title">
                  {live && <span className="live-tag">LIVE</span>} {p.title}
                  {p.sub ? <span className="muted"> · {p.sub}</span> : null}
                </div>
                <div className="muted small">
                  {live
                    ? `until ${fmtTime(p.stop)}`
                    : `${new Date(p.start).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(p.start)}`} · {ch.name}
                  {channels.length > 1 ? ` +${channels.length - 1} more` : ''}
                  {' '}<GameBadge epgKey={p.epgKey} start={p.start} />
                </div>
              </div>
            </button>
          )
        }}
      </Found>
      {res.movies.length > 0 && (
        <section>
          <h3>Movies</h3>
          <div className="shelf-row wrap">
            {res.movies.map((m) => (
              <button key={m.id} className="shelf-item" data-nav onClick={() => openTitle('movie', m.id)}>
                <Poster src={m.poster} name={displayTitle(m.name)} fallback={() => fallbackPoster('movie', m)} />
                <span title={m.name}>
                  {displayTitle(m.name)}
                  {(m.versions?.length ?? 0) > 1
                    ? <small className="muted"> · {m.versions!.length} versions</small>
                    : null}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {res.series.length > 0 && (
        <section>
          <h3>Series</h3>
          <div className="shelf-row wrap">
            {res.series.map((s) => (
              <button key={s.id} className="shelf-item" data-nav onClick={() => openTitle('series', s.id)}>
                <Poster
                  src={s.poster}
                  name={displayTitle(s.name)}
                  fallback={() => fallbackPoster('series', s)}
                  prefer={isWeakPoster('series', s)}
                />
                <span title={s.name}>
                  {displayTitle(s.name)}
                  {(s.versions?.length ?? 0) > 1
                    ? <small className="muted"> · {s.versions!.length} versions</small>
                    : null}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

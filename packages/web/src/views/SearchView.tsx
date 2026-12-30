// Search: channels, movies, shows, and what is on TV.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keysMode, padMode } from '../input/mode'
import { offerWhileTyping, openKeyboard } from '../input/keyboard'
import { fallbackPoster, isWeakPoster } from '../data/art'
import { searchProgrammes } from '../data/queries'
import { NOTHING_FOUND, useSearch } from '../data/search'
import { forgetSearches, recentSearches, rememberSearch } from '../data/searches'
import type { Movie, Series } from '@broadcastr/core/types'
import { titleOf } from '@broadcastr/core/lib/vodVersions'
import type { ProgrammeHit } from '../backend/types'
import { openProgramme } from './programme/store'
import { fmtTime } from '@broadcastr/core/lib/util'
import { GameBadge } from './programme/ProgrammeActions'
import { useAsync, useDataVersion } from '../lib/hooks'
import { Failed } from '../ui/Failed'
import { Icon } from '../ui/Icon'
import { Logo, Poster } from '../ui/Logo'
import { SearchField } from '../ui/SearchField'
import { player } from '../player/controller'
import { navigate, openTitle, stepsIn } from '../app/nav'
import { useApp } from '../app/state'

/**
 * What was last opened from the results, and how far into the history this page was then. Back from a title's page
 * finds it there again, and the highlight belongs on that title: from the box at the top it is many presses of a
 * remote away.
 */
let opened: { id: string, steps: number } | undefined

/** How many channels and programmes are shown at first, so that each kind of result is in sight */
const CHANNELS_FIRST = 6
const PROGRAMMES_FIRST = 8

/** Under a title's name: its year (a provider's own name has it already) and how many copies there are */
const about = (x: Movie | Series) => [
  x.title && x.year, (x.versions?.length ?? 0) > 1 && `${x.versions!.length} versions`,
].filter(Boolean).join(' · ')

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
  const view = useRef<HTMLDivElement>(null)
  const back = useRef<{ id: string, q: string } | undefined>(undefined)
  // What was searched for before, on this device: a word is long to type on a TV
  const profile = useApp((s) => s.user?.id) ?? ''
  const [recent, setRecent] = useState(() => recentSearches(profile))
  // (what is in the box, not `q`: our keyboard says it is done before this is drawn again)
  const remember = () => setRecent(rememberSearch(profile, input.current?.value ?? q))
  useEffect(() => {
    const box = input.current
    box?.focus()
    // Back from something found here, with a keyboard, a controller or a remote: on to that, once it is found again
    // (below). The box has the focus until then: with nothing to hold it, it goes looking for a place by itself.
    const was = opened
    opened = undefined
    if (was && was.steps === stepsIn() && keysMode() && q.trim()) back.current = { id: was.id, q }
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
  // While our keyboard is open it is all the arrows reach: it offers the earlier searches itself
  useEffect(() => {
    const box = input.current
    return box ? offerWhileTyping(box, () => recentSearches(profile)) : undefined
  }, [profile])
  useEffect(() => { sessionStorage.setItem('broadcastr.q', q) }, [q])
  // (the server answers nothing for a letter or two, so don't ask)
  const term = dq.trim()
  const lists = useDataVersion('channels', 'movies', 'series', 'sources', 'matches', 'parental')
  const [found, loading, failed] = useSearch(term, lists)
  const guide = useDataVersion('programmes', 'channels', 'parental')
  const [{ of: hitsOf, hits }, tvAsking, tvFailing] = useAsync(
    async () => ({ of: term, hits: term.length >= 3 ? await searchProgrammes(term) : [] }),
    [term, guide],
    { of: '', hits: [] as ProgrammeHit[] }
  )
  // (as with the rest: this term's are there already, and are only being asked for again)
  const tvLoading = tvAsking && hitsOf !== term
  const tvFailed = hitsOf !== term ? tvFailing : null
  // (what a failed search left are the answers to another one)
  const res = failed ? NOTHING_FOUND : found.res
  const onTv = tvFailed ? [] : hits
  const again = () => { failed?.again(); tvFailed?.again() }
  // What somebody came back from is found again: the highlight goes there, with the page around it
  useEffect(() => {
    const to = back.current
    if (!to || loading || tvLoading) return
    back.current = undefined
    // (not for somebody who has typed or gone elsewhere meanwhile)
    if (to.q !== q || document.activeElement !== input.current) return
    const hit = [...(view.current?.querySelectorAll<HTMLElement>('[data-nav-id]') ?? [])]
      .find((el) => el.dataset.navId === to.id)
    if (!hit) return
    hit.focus({ preventScroll: true })
    hit.scrollIntoView({ block: 'center' })
  }, [loading, tvLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const empty = term.length >= 2
    && !loading
    && !tvLoading
    && !failed
    && !tvFailed
    && found.term === term
    && !res.channels.length
    && !res.movies.length
    && !res.series.length
    && !onTv.length
  const now = Date.now()

  return (
    <div
      className="search-view"
      ref={view}
      onClickCapture={(e) => {
        const hit = (e.target as Element).closest<HTMLElement>('section:not(.searched) [data-nav]')
        if (!hit) return
        remember()
        opened = hit.dataset.navId ? { id: hit.dataset.navId, steps: stepsIn() } : undefined
      }}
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
      {(failed || tvFailed) && (
        <Failed
          failed={{ why: (failed ?? tvFailed)!.why, again }}
          says={failed ? 'The search didn’t work.' : 'What is on TV couldn’t be searched.'}
        />
      )}
      {res.meant && !loading && (
        <p className="muted pad meant">Nothing is called “{dq.trim()}”. Showing <b>{res.meant}</b>.</p>
      )}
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
              data-nav
              onClick={() => { forgetSearches(profile); setRecent([]); input.current?.focus() }}
            >
              Clear recent searches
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
            data-nav-id={'channel ' + c.id}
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
              data-nav-id={'programme ' + p.epgKey + p.start}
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
              <button
                key={m.id}
                className="shelf-item"
                data-nav
                data-nav-id={'movie ' + m.id}
                onClick={() => openTitle('movie', m.id)}
              >
                <Poster src={m.poster} name={titleOf(m)} fallback={() => fallbackPoster('movie', m)} />
                <span title={m.name}>{titleOf(m)}</span>
                <small className="muted">{about(m)}</small>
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
              <button
                key={s.id}
                className="shelf-item"
                data-nav
                data-nav-id={'series ' + s.id}
                onClick={() => openTitle('series', s.id)}
              >
                <Poster
                  src={s.poster}
                  name={titleOf(s)}
                  fallback={() => fallbackPoster('series', s)}
                  prefer={isWeakPoster('series', s)}
                />
                <span title={s.name}>{titleOf(s)}</span>
                <small className="muted">{about(s)}</small>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

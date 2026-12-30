// Telling broadcastr which title on TMDB this is, when it guessed wrong. A title may be several files, and two films
// that were taken for one are told apart here: a file matched by itself is a title of its own from then on.

import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { errMsg } from '@broadcastr/core/lib/util'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import type { Movie, Series } from '@broadcastr/core/types'
import { bump, useIsAdmin, toast } from '../../app/state'
import { detailContext } from '../../app/nav'
import { useCouch } from '../../input/couch'
import { Icon } from '../../ui/Icon'
import { CloseX } from '../../ui/CloseX'
import { get, post } from '../../backend/http'
import { usePlaces } from './files'


type Title = Movie | Series
/** Plex, Jellyfin and Emby keep their own details */
const canMatch = (x: Title) => !x.sourceId.startsWith('srv:')
const isFile = (x: Title) => x.sourceId.startsWith('lib:')

/**
 * Admins: point a title at the right TMDB entry, a provider's as well as one from your own folders (Plex, Jellyfin
 * and Emby keep their own details). `copies`: every copy this title is shown as.
 */
export function MatchButton ({ kind, item, copies, matched }: {
  kind: 'movie' | 'series'
  item: Title
  copies: Title[]
  matched: boolean
}) {
  const admin = useIsAdmin()
  const [open, setOpen] = useState(false)
  const all = copies.length ? copies : [item]
  if (!admin || !all.some(canMatch)) return null
  return (
    <>
      <button
        className="btn ghost"
        onClick={() => setOpen(true)}
        title="The artwork and details come from TMDB, matched by its name. Pick the right title when the match is wrong or missing, or when two different films were taken for one."
      >
        <Icon name="search" size={16} />
        {matched ? 'Fix match' : 'Find a match'}
      </button>
      {open && createPortal(<MatchDialog kind={kind} copies={all} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

interface MatchHit { tmdbId: number, title: string, original: string, year: string, poster?: string, overview: string }

/** The whole title, or one file of it by itself */
const ALL = 'all'

function MatchDialog ({ kind, copies, onClose }: {
  kind: 'movie' | 'series'
  copies: Title[]
  onClose: () => void
}) {
  const couch = useCouch()
  const mine = copies.filter(canMatch)
  const files = mine.every(isFile)
  // (one file and nothing else: there is nothing to choose between)
  const several = copies.length > 1
  const [forId, setFor] = useState(several ? ALL : mine[0].id)
  const places = usePlaces(kind, mine)
  const one = mine.find((c) => c.id === forId)
  const [q, setQ] = useState(() => cleanTitle(mine[0].name))
  const [year, setYear] = useState(mine[0].year ?? '')
  // What is looked for begins as the file's own name says, not as the match that is to be put right calls it,
  // until somebody types: one file by itself by its own name, which is what tells it from the others
  const typed = useRef(false)
  const file = kind === 'movie' ? places[(one ?? mine[0]).id] : undefined
  useEffect(() => {
    if (typed.current) return
    const seed = file ? fromFile(file, !one) : undefined
    setQ(seed?.q || cleanTitle((one ?? mine[0]).name))
    setYear(seed?.q ? seed.year : (one ?? mine[0]).year ?? '')
  }, [file, forId]) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState<number | 'none' | 'auto' | null>(null)
  const [hits, setHits] = useState<MatchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    const t = q.trim()
    if (t.length < 2) { setHits([]); return }
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      get<MatchHit[]>(
        `/api/meta/search?kind=${kind}&q=${encodeURIComponent(t)}${/^\d{4}$/.test(year) ? '&year=' + year : ''}`
      )
        .then((r) => { if (live) { setHits(r); setErr('') } })
        .catch((e) => { if (live) setErr(errMsg(e)) })
        .finally(() => { if (live) setLoading(false) })
    }, 350)
    return () => { live = false; clearTimeout(timer) }
  }, [q, year, kind])
  const choose = (id: string) => { typed.current = false; setFor(id) }
  const pick = async (what: number | 'none' | 'auto') => {
    setBusy(what)
    const alone = several && !!one
    try {
      await post('/api/meta/match', {
        kind,
        id: (one ?? mine[0]).id,
        ids: (one ? [one] : mine).map((c) => c.id),
        tmdbId: typeof what === 'number' ? what : null,
        alone,
        auto: what === 'auto',
      })
      toast(
        what === 'auto' ? 'It is matched by its name again.'
          : alone && what === 'none' ? 'It is a title of its own now, under its own name.'
          : alone ? 'Matched, as a title of its own.'
          : what === 'none' ? "It won't be matched automatically any more."
          : 'Matched. Details updated.'
      )
      // (which copies are this title's has changed: what the list it was opened from said of them no longer holds)
      detailContext.set({ from: null })
      // (the server says so too, a moment later: the page is still the old one until then)
      bump(['art', 'matches'])
      onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(null) }
  }
  const noun = kind === 'movie' ? 'movie' : 'show'
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog match-dialog" role="dialog" aria-label="Fix match" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>Which {noun} is this?</h2>
        <p className="muted small">
          Pick the right one and the poster, description and cast
          {kind === 'series' ? ' (and episode details)' : ''} come from it.
        </p>
        {several
          ? (
            <div className="match-for" role="radiogroup" aria-label="What to match">
              <ForRow on={forId === ALL} onPick={() => choose(ALL)}>
                <b>The whole title</b>
                <span className="muted small">
                  {files ? (mine.length > 1 ? `All ${mine.length} of your files` : 'Your file')
                    : mine.length > 1 ? `All ${mine.length} copies` : 'One copy'}
                  {copies.length > mine.length ? ', and the copies listed with it' : ''}
                </span>
              </ForRow>
              {mine.map((c) => (
                <ForRow key={c.id} on={forId === c.id} onPick={() => choose(c.id)}>
                  <b className="match-file">{places[c.id] || c.name}</b>
                  <span className="muted small">
                    Only this {!isFile(c) ? 'copy' : kind === 'movie' ? 'file' : 'folder'}: it becomes a title of its own
                  </span>
                </ForRow>
              ))}
            </div>
          )
          : places[mine[0].id] && <p className="file-line"><code>{places[mine[0].id]}</code></p>}
        <div className="row match-search">
          <input
            className="grow"
            value={q}
            onChange={(e) => { typed.current = true; setQ(e.target.value) }}
            placeholder="Title"
            aria-label="Title"
            autoFocus={!couch}
          />
          <input
            className="match-year"
            value={year}
            onChange={(e) => { typed.current = true; setYear(e.target.value.replace(/\D/g, '').slice(0, 4)) }}
            placeholder="Year"
            aria-label="Year"
            inputMode="numeric"
          />
        </div>
        <div className="match-list">
          {loading && !hits.length && <div className="spinner inline" />}
          {err && <p className="error-text small">{err}</p>}
          {!loading && !err && q.trim().length >= 2 && !hits.length && (
            <p className="muted small">Nothing found on TMDB. Try a shorter title, or leave out the year.</p>
          )}
          {hits.map((h, i) => (
            <button
              key={h.tmdbId}
              className="match-row"
              data-nav-default={(couch && !several && i === 0) || undefined}
              disabled={busy !== null}
              onClick={() => void pick(h.tmdbId)}
            >
              <span className="match-poster">
                {h.poster
                  ? <img src={h.poster} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  : <Icon name={kind === 'movie' ? 'movie' : 'series'} size={18} />}
              </span>
              <span className="grow match-text">
                <span>
                  <b>{h.title}</b>
                  {h.year && <span className="muted"> ({h.year})</span>}
                  {h.original && h.original !== h.title && <span className="muted small"> · {h.original}</span>}
                </span>
                {h.overview && <span className="match-overview muted small">{h.overview}</span>}
              </span>
              {busy === h.tmdbId ? <span className="spinner inline small" /> : <Icon name="right" size={16} />}
            </button>
          ))}
        </div>
        <div className="row end gm-end">
          <button
            className="btn ghost"
            disabled={busy !== null}
            title="Forget what was chosen here: it is matched by its name again, and listed with the copies of that name"
            onClick={() => void pick('auto')}
          >
            Automatic
          </button>
          <button
            className="btn ghost"
            disabled={busy !== null}
            title="None of these: keep its own name and artwork, and don't match it automatically"
            onClick={() => void pick('none')}
          >
            No match
          </button>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

function ForRow ({ on, onPick, children }: { on: boolean, onPick: () => void, children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={'match-for-row' + (on ? ' on' : '')}
      data-nav-default={on || undefined}
      onClick={onPick}
    >
      <span className="match-for-text">{children}</span>
      <span className={'vers-check' + (on ? ' on' : '')} aria-hidden><Icon name="check" size={14} /></span>
    </button>
  )
}

/** "The.Matrix.1999.1080p.BluRay" → "The Matrix", for the search box */
const cleanTitle = (s: string) =>
  displayTitle(s).replace(/[._]+/g, ' ')
    .replace(/\(?(19|20)\d{2}\)?.*$/, '')
    .replace(/\b(1080p|720p|2160p|4k|bluray|web-?dl|x26[45]|hevc)\b.*$/i, '')
    .trim()
    || s

/**
 * What to look for, read from where a file is. A whole title: from its folder's name when that has the year, as
 * that is usually the cleanest. One file by itself: from its own name, which is what tells it from the others.
 */
function fromFile (file: string, whole: boolean): { q: string, year: string } {
  const parts = file.split(/[\\/]/)
  const base = (parts.pop() ?? '').replace(/\.[a-z0-9]{2,5}$/i, '')
  const folder = parts.pop() ?? ''
  const from = whole && /\b(19|20)\d{2}\b/.test(folder) ? folder : base
  return { q: cleanTitle(from), year: from.match(/\b((?:19|20)\d{2})\b/)?.[1] ?? '' }
}

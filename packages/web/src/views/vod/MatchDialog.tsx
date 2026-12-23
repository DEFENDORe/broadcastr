// Telling broadcastr which title on TMDB this is, when it guessed wrong.

import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { errMsg } from '@broadcastr/core/lib/util'
import type { Movie, Series } from '@broadcastr/core/types'
import { createStore } from '../../lib/store'
import { useIsAdmin, toast } from '../../app/state'
import { Icon } from '../../ui/Icon'
import { get, post } from '../../backend/http'
import { filesInWords, useFiles } from './files'

export const matchStore = createStore({ n: 0 })

/**
 * Admins, titles from your own folders: point it at the right TMDB entry (Plex, Jellyfin and Emby keep their
 * own details)
 */
export function MatchButton ({ kind, item, matched }: {
  kind: 'movie' | 'series'
  item: Movie | Series
  matched: boolean
}) {
  const admin = useIsAdmin()
  const [open, setOpen] = useState(false)
  if (!admin || !item.sourceId.startsWith('lib:')) return null
  return (
    <>
      <button
        className="btn ghost"
        onClick={() => setOpen(true)}
        title="The artwork and details come from TMDB, matched by the file's name. Pick the right title when the match is wrong or missing."
      >
        <Icon name="search" size={16} />
        {matched ? 'Fix match' : 'Find a match'}
      </button>
      {open && createPortal(<MatchDialog kind={kind} item={item} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

interface MatchHit { tmdbId: number, title: string, original: string, year: string, poster?: string, overview: string }

function MatchDialog ({ kind, item, onClose }: {
  kind: 'movie' | 'series'
  item: Movie | Series
  onClose: () => void
}) {
  const [q, setQ] = useState(() => cleanTitle(item.name))
  const [year, setYear] = useState(item.year ?? '')
  const [busy, setBusy] = useState<number | 'none' | null>(null)
  const [hits, setHits] = useState<MatchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const file = filesInWords(useFiles(kind, item))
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
  const pick = async (tmdbId: number | null) => {
    setBusy(tmdbId ?? 'none')
    try {
      await post('/api/meta/match', { kind, id: item.id, tmdbId })
      toast(tmdbId ? 'Matched. Details updated.' : "It won't be matched automatically any more.")
      matchStore.set({ n: matchStore.get().n + 1 })
      onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(null) }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog match-dialog"
        role="dialog"
        aria-label="Fix match"
        data-nav-scope
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2 className="grow">Which {kind === 'movie' ? 'movie' : 'show'} is this?</h2>
          <button title="Close" className="ib" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        <p className="muted small">
          Read from its name: {item.name}
          {item.year ? ` (${item.year})` : ''}
          . Pick the right one and the poster, description and cast
          {kind === 'series' ? ' (and episode details)' : ''} come from it.
        </p>
        {file && <p className="file-line">{file.label}: <code>{file.text}</code></p>}
        <div className="row match-search">
          <input
            className="grow"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Title"
            aria-label="Title"
            autoFocus
          />
          <input
            className="match-year"
            value={year}
            onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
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
          {hits.map((h) => (
            <button key={h.tmdbId} className="match-row" disabled={busy !== null} onClick={() => void pick(h.tmdbId)}>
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
        <button className="linkish small" disabled={busy !== null} onClick={() => void pick(null)}>
          None of these: don't match it (keep the file's own name and artwork)
        </button>
      </div>
    </div>
  )
}

/** "The.Matrix.1999.1080p.BluRay" → "The Matrix", for the search box */
const cleanTitle = (s: string) =>
  s.replace(/[._]+/g, ' ')
    .replace(/\(?(19|20)\d{2}\)?.*$/, '')
    .replace(/\b(1080p|720p|2160p|4k|bluray|web-?dl|x26[45]|hevc)\b.*$/i, '')
    .trim()
    || s

// Settings: artwork and details from TMDB.

import { useState } from 'react'
import { useNow, useAsync } from '../../lib/hooks'
import { backend } from '../../backend'
import { useIsAdmin, useApp, toast } from '../../app/state'
import { useServerSettings } from './ServerPanel'
import { OnOff } from './parts'
import { TmdbNotice } from '../../ui/TmdbNotice'

function TmdbActivity () {
  const tick = useNow(3000)
  const [t] = useAsync(() => backend.tmdbStatus(), [tick], { on: false, found: 0, missed: 0, errors: 0, lastError: '' })
  if (!t.found && !t.missed && !t.errors) {
    return <p className="muted small">TMDB is on. Posters and details are looked up as you browse Movies and Series.</p>
  }
  return (
    <p className="muted small">
      Since the server started: {t.found} found on TMDB, {t.missed} not found{t.errors ? `, ${t.errors} failed` : ''}
      {t.requests ? `, in ${t.requests.toLocaleString()} request${t.requests === 1 ? '' : 's'}` : ''}.
      {' '}
      broadcastr asks at most 20 times a second (TMDB allows about 40) and keeps every answer, so a title is
      only looked up once.
      {t.refused
        ? (
          <span className="error-text"> TMDB said "too many requests" {t.refused} time
            {t.refused === 1 ? '' : 's'}
            ; broadcastr waited as asked. If this keeps happening, something else at your address is using TMDB heavily.
          </span>
        )
        : null}
      {t.lastError && <span className="error-text"> Last problem: {t.lastError}</span>}
    </p>
  )
}

/** Server: the TMDB key is the admin's and works for every profile */
export function ServerArtwork () {
  const admin = useIsAdmin()
  const tmdb = useApp((x) => x.tmdb)
  return (
    <section className="card-section">
      <h2>Posters &amp; details</h2>
      <p className="muted small">
        This covers everything in Movies and Series, whether it comes from an IPTV provider, your own folders,
        or Plex, Jellyfin or Emby. Pages use what the source itself gives first: your provider's details, your
        library's artwork and .nfo files. With TMDB they become rich pages: ratings, cast with
        photos, reviews, trailers, episode info, "More like this" matched to what you have, and posters for
        anything missing. Lookups happen once on the server and are shared by every profile.
      </p>
      {admin
        ? <TmdbKeyEditor />
        : <p>{tmdb ? 'TMDB is on.' : 'TMDB is off. An admin can turn it on here.'}</p>}
      {tmdb && <TmdbActivity />}
      <TmdbNotice />
    </section>
  )
}

function TmdbKeyEditor () {
  const { s, save } = useServerSettings()
  const [key, setKey] = useState<string | null>(null)
  if (!s) return null
  const value = key ?? s.tmdbKey
  const commit = async () => {
    if (key === null || key.trim() === s.tmdbKey) return
    // (without one of their own, the one broadcastr came with is used again, if TMDB was on)
    if (!await save({ tmdbKey: key.trim(), ...(key.trim() ? { tmdbEnabled: true } : {}) })) { setKey(null); return }
    // (what it answered before is only thrown away to look again sooner)
    await backend.clearTmdbCache().catch(() => undefined)
    toast(key.trim() ? 'TMDB key saved.' : s.tmdbIncluded ? 'Using the key broadcastr came with.' : 'TMDB key removed.')
  }
  const works = !!s.tmdbKey || s.tmdbIncluded
  return (
    <>
      <OnOff
        label="Use TMDB for titles, posters, details, cast and reviews"
        hint="Sends the names of your movies and shows, of programmes your guides say too little about, and what is searched for when it finds a movie or a show, to TMDB. Never your provider or logins."
        checked={s.tmdbEnabled && works}
        disabled={!works}
        onChange={(v) => void save({ tmdbEnabled: v })}
      />
      <label className="field">
        <span>{s.tmdbIncluded ? 'Your own TMDB key (optional)' : 'TMDB API key or read-access token'}</span>
        <input
          type="password"
          value={value}
          onChange={(e) => setKey(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') void commit() }}
          placeholder={s.tmdbIncluded ? 'Using the key broadcastr came with' : 'Paste your key from themoviedb.org'}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <p className="muted small">
        {s.tmdbIncluded && 'broadcastr came with a key that everybody shares. If it ever stops working, use your own. '}
        Get a key: sign up at themoviedb.org → Settings → API (free for personal use).
      </p>
    </>
  )
}

// Settings: artwork and details from TMDB.

import { useState } from 'react'
import { useNow, useAsync } from '../../lib/hooks'
import { backend } from '../../backend'
import { useIsAdmin, useApp, toast } from '../../app/state'
import { useServerSettings } from './ServerPanel'
import { OnOff } from './parts'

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
        library's artwork and .nfo files. With a free TMDB key they become rich pages: ratings, cast with
        photos, reviews, trailers, episode info, "More like this" matched to what you have, and posters for
        anything missing. Lookups happen once on the server and are shared by every profile.
      </p>
      {admin
        ? <TmdbKeyEditor />
        : <p>{tmdb ? 'TMDB is on.' : 'TMDB is off. An admin can add a key in Settings → Posters & details.'}</p>}
      {tmdb && <TmdbActivity />}
      <p className="muted small">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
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
    await save({ tmdbKey: key.trim(), tmdbEnabled: !!key.trim() })
    await backend.clearTmdbCache()
    toast(key.trim() ? 'TMDB key saved.' : 'TMDB turned off.')
  }
  return (
    <>
      <label className="field">
        <span>TMDB API key or read-access token</span>
        <input
          type="password"
          value={value}
          onChange={(e) => setKey(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') void commit() }}
          placeholder="Paste your key from themoviedb.org"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <OnOff
        label="Use TMDB for details, cast, reviews and missing posters"
        checked={s.tmdbEnabled}
        disabled={!s.tmdbKey}
        onChange={(v) => void save({ tmdbEnabled: v })}
      />
      <p className="muted small">
        Get a key: sign up at themoviedb.org → Settings → API (free for personal use). Only titles are sent to
        TMDB, never your provider or logins.
      </p>
    </>
  )
}

// Settings → Media library (admin): your own folders, and media servers (Plex, Jellyfin, Emby).

import { useEffect, useRef, useState } from 'react'
import type { Library, MediaServer } from '@broadcastr/core/types'
import { useApp, toast, bump } from '../../app/state'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { get, post, del } from '../../backend/http'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { Failed } from '../../ui/Failed'
import { QrCode } from '../../ui/QrCode'
import { canOpenLinks } from '../../shell/shell'
import { errMsg } from '@broadcastr/core/lib/util'
import { FolderPicker, OnOff } from './parts'
import { CloseX } from '../../ui/CloseX'

const many = (n = 0, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`

type LibraryRow = Library & { scanning?: { phase: string, done: number, total: number }, watching?: boolean }

export function LibraryPanel () {
  const v = useDataVersion('libraries', 'sources')
  const imports = useApp((s) => s.imports)
  const [libs, , failed] = useAsync(
    () => get<LibraryRow[]>('/api/libraries'),
    [v, Object.keys(imports).join()],
    [] as LibraryRow[]
  )
  const [editing, setEditing] = useState<Partial<Library> | null>(null)
  return (
    <>
      <section className="card-section">
        <div className="section-head">
          <h2>Your media</h2>
          <button
            title="Add folders of movies or TV shows on the server's computer"
            className="btn"
            onClick={() => setEditing({ kind: 'movies', paths: [''], enabled: true })}
          >
            <Icon name="plus" size={16} />
            Add library
          </button>
        </div>
        <p className="muted">
          Point broadcastr at folders of movies or TV shows on the server and they appear in Movies and Series
          next to your IPTV content, with posters, resume and continue watching. Files play directly when the
          device can play them, and are converted on the fly when it can't.
        </p>
        <details className="muted small"><summary>How to name things</summary>
          <p>
            Movies: <code>
              Movies/The Matrix (1999)/The Matrix (1999).mkv
            </code> or <code>The.Matrix.1999.1080p.mkv</code>
            . TV: <code>TV/Show Name (2005)/Season 01/Show Name - S01E02 - Title.mkv</code>
            .
            A <code>
              poster.jpg
            </code> / <code>
              fanart.jpg
            </code> next to the files and
            Kodi-style <code>.nfo</code> files are used when present. Samples, trailers and extras are skipped.
          </p>
        </details>
        {failed && !libs.length && <Failed failed={failed} what="The libraries" />}
        {!failed && !libs.length && (
          <div className="empty-card"><Icon name="folder" size={36} /><p>No libraries yet.</p></div>
        )}
        {libs.map((l) => {
          const imp = imports['lib:' + l.id]
          return (
            <div key={l.id} className={'source-row' + (l.enabled ? '' : ' disabled')}>
              <div className="source-main">
                <div className="source-name">
                  <span className="tag">{l.kind === 'movies' ? 'Movies' : 'TV'}</span> {l.name}
                </div>
                <div className="muted small">{l.paths.join(' · ')}</div>
                <div className="muted small">
                  {l.kind === 'movies'
                    ? `${(l.counts?.movies ?? 0).toLocaleString()} movies`
                    : `${many(l.counts?.series, 'show')} · ${many(l.counts?.episodes, 'episode')}`}
                  {l.lastScan
                    ? ` · scanned ${new Date(l.lastScan).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                    : ''}
                  {l.watching ? ' · watching for changes' : ''}
                </div>
                {l.status && !imp && <div className="error-text small">{l.status}</div>}
                {imp && (
                  <div className="import-progress">
                    <div className="small">{imp.phase}{imp.detail ? ` · ${imp.detail}` : ''}</div>
                    <div className={'bar' + (imp.percent === undefined ? ' indeterminate' : '')}>
                      <div style={{ width: `${imp.percent ?? 30}%` }} />
                    </div>
                  </div>
                )}
              </div>
              <div className="source-actions">
                <button
                  title="Look through the folders again for new, changed and removed files"
                  className="btn ghost"
                  disabled={!!imp}
                  onClick={() => post(`/api/libraries/${l.id}/scan`).then(() => toast('Scanning…'))}
                >
                  <Icon name="refresh" size={16} />
                  Scan
                </button>
                <button
                  title="Edit this library: its name and folders"
                  className="ib"
                  onClick={() => setEditing(l)}
                  aria-label="Edit library"
                >
                  <Icon name="edit" />
                </button>
              </div>
            </div>
          )
        })}
      </section>
      {editing && <LibraryDialog lib={editing} onClose={() => setEditing(null)} />}
      <MediaServersPanel />
    </>
  )
}

// ---------------------------------------------------------------- media servers (Plex, Jellyfin, Emby)

type ServerRow = MediaServer & { syncing?: { phase: string, done: number } }
type ServerDraft = Partial<MediaServer> & { password?: string }
const SERVER_KINDS: { id: MediaServer['type'], name: string, port: string }[] = [
  { id: 'plex', name: 'Plex', port: '32400' },
  { id: 'jellyfin', name: 'Jellyfin', port: '8096' },
  { id: 'emby', name: 'Emby', port: '8096' },
]
const kindName = (t?: string) => SERVER_KINDS.find((k) => k.id === t)?.name ?? ''

function MediaServersPanel () {
  const v = useDataVersion('libraries', 'sources')
  const imports = useApp((s) => s.imports)
  const [list, , failed] = useAsync(
    () => get<ServerRow[]>('/api/servers'), [v, Object.keys(imports).join()], [] as ServerRow[]
  )
  const [editing, setEditing] = useState<ServerDraft | null>(null)
  return (
    <section className="card-section">
      <div className="section-head">
        <h2>Media servers</h2>
        <button
          title="Connect a Plex, Jellyfin or Emby server: its movies and shows appear here and play through broadcastr"
          className="btn"
          onClick={() => setEditing({ type: 'plex', enabled: true })}
        >
          <Icon name="plus" size={16} />
          Add server
        </button>
      </div>
      <p className="muted">
        Already run Plex, Jellyfin or Emby? Connect it and its movies and shows appear here with the artwork
        and details it already has. They play straight from your server, so they count as your own content:
        nothing touches your IPTV provider's connections.
      </p>
      {failed && !list.length && <Failed failed={failed} what="The media servers" />}
      {!failed && !list.length && (
        <div className="empty-card"><Icon name="server" size={36} /><p>No media servers connected.</p></div>
      )}
      {list.map((s) => {
        const imp = imports['srv:' + s.id]
        return (
          <div key={s.id} className={'source-row' + (s.enabled ? '' : ' disabled')}>
            <div className="source-main">
              <div className="source-name"><span className="tag">{kindName(s.type)}</span> {s.name}</div>
              <div className="muted small">{s.url}{s.version ? ` · version ${s.version}` : ''}</div>
              <div className="muted small">
                {many(s.counts?.movies, 'movie')} · {many(s.counts?.series, 'show')}
                {' · '}{many(s.counts?.episodes, 'episode')}
                {s.lastSync
                  ? ` · updated ${new Date(s.lastSync).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                  : ''}
              </div>
              {s.status && !imp && <div className="error-text small">{s.status}</div>}
              {imp && (
                <div className="import-progress">
                  <div className="small">{imp.phase}{imp.detail ? ` · ${imp.detail}` : ''}</div>
                  <div className="bar indeterminate"><div /></div>
                </div>
              )}
            </div>
            <div className="source-actions">
              <button
                title="Fetch the list of movies and shows from the media server again"
                className="btn ghost"
                disabled={!!imp}
                onClick={() => post(`/api/servers/${s.id}/sync`).then(() => toast('Updating…'))}
              >
                <Icon name="refresh" size={16} />
                Update
              </button>
              <button
                title="Edit this media server: its address, sign-in and which libraries to show"
                className="ib"
                onClick={() => setEditing(s)}
                aria-label="Edit media server"
              >
                <Icon name="edit" />
              </button>
            </div>
          </div>
        )
      })}
      {editing && <MediaServerDialog server={editing} onClose={() => setEditing(null)} />}
    </section>
  )
}

function MediaServerDialog ({ server, onClose }: { server: ServerDraft, onClose: () => void }) {
  const [s, setS] = useState<ServerDraft>(server)
  const [useKey, setUseKey] = useState(false)
  const [found, setFound] = useState<{ name: string, version?: string, sections: NonNullable<MediaServer['sections']> }
    | null>(
    server.sections ? { name: server.name ?? '', version: server.version, sections: server.sections } : null
  )
  const [busy, setBusy] = useState<'test' | 'save' | 'plex' | null>(null)
  const [plexUrl, setPlexUrl] = useState('')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const up = (p: ServerDraft) => {
    setS((x) => ({ ...x, ...p }))
    if ('url' in p || 'token' in p || 'password' in p || 'username' in p || 'type' in p) setFound(null)
  }
  const kind = SERVER_KINDS.find((k) => k.id === s.type) ?? SERVER_KINDS[0]
  const hasLogin = s.type === 'plex'
    ? !!(s.token || s.hasToken)
    : !!(s.token || s.hasToken || (s.username && s.password))
  const sections = found?.sections ?? []
  const chosen = (key: string) => !s.libraries?.length || s.libraries.includes(key)
  const toggle = (key: string) => {
    const all = sections.map((x) => x.key)
    const cur = s.libraries?.length ? s.libraries : all
    const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    setS((x) => ({ ...x, libraries: next.length === all.length ? undefined : next }))
  }
  const test = async () => {
    setBusy('test')
    try {
      setFound(await post('/api/servers/test', s))
    } catch (e) {
      setFound(null)
      toast(errMsg(e), 'error')
    } finally {
      setBusy(null)
    }
  }
  const save = async () => {
    setBusy('save')
    try {
      const saved = await post<MediaServer>('/api/servers', s)
      bump(['libraries', 'sources'])
      toast(`${saved.name} connected. Bringing in its movies and shows…`)
      onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(null) }
  }
  // Plex sign-in: Plex shows a page to approve, and the token comes back here. The password never passes
  // through broadcastr.
  const plexSignIn = async () => {
    setBusy('plex')
    try {
      const pin = await post<{ id: string, url: string }>('/api/servers/plex/pin')
      setPlexUrl(pin.url)
      if (canOpenLinks) window.open(pin.url, '_blank', 'noopener')
      for (let i = 0; i < 150 && alive.current; i++) {
        await new Promise((r) => setTimeout(r, 2000))
        const r = await get<{ token?: string }>(`/api/servers/plex/pin/${pin.id}`)
        if (r.token) {
          if (alive.current) {
            up({ token: r.token })
            setPlexUrl('')
            toast('Signed in to Plex.')
          }
          return
        }
      }
      if (alive.current) toast('The Plex sign-in was not finished. Try again.', 'error')
    } catch (e) { toast(errMsg(e), 'error') } finally { if (alive.current) setBusy(null) }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>{server.id ? `Edit ${server.name}` : 'Connect a media server'}</h2>
        {!server.id && (
          <div className="seg wide">
            {SERVER_KINDS.map((k) => (
              <button
                key={k.id}
                aria-pressed={s.type === k.id}
                className={s.type === k.id ? 'on' : ''}
                onClick={() => up({ type: k.id, token: undefined, username: undefined, password: undefined })}
              >
                {k.name}
              </button>
            ))}
          </div>
        )}
        <label>Address of your {kind.name} server
          <input
            value={s.url ?? ''}
            onChange={(e) => up({ url: e.target.value })}
            placeholder={`http://192.168.1.20:${kind.port}`}
            spellCheck={false}
            autoFocus={!server.id}
          />
        </label>
        {s.type === 'plex' ? (
          <>
            <div className="row">
              <button
                title="Opens Plex to approve the connection. Your Plex password never passes through broadcastr."
                className="btn ghost"
                disabled={busy === 'plex'}
                onClick={() => void plexSignIn()}
              >
                {busy === 'plex' ? 'Waiting for Plex…'
                  : s.token || s.hasToken ? 'Sign in to Plex again'
                  : 'Sign in with Plex'}
              </button>
              {(s.token || s.hasToken) && busy !== 'plex' && (
                <span className="muted small"><Icon name="check" size={14} /> Signed in</span>
              )}
            </div>
            {plexUrl && !canOpenLinks && (
              <div className="plex-scan">
                <QrCode text={plexUrl} label="Plex's sign-in page" />
                <p className="muted small">
                  Scan this with your phone, sign in to Plex and approve. This screen carries on by itself.
                </p>
              </div>
            )}
            {plexUrl && canOpenLinks && (
              <p className="muted small">
                A Plex page should have opened. If it
                didn't, <a href={plexUrl} target="_blank" rel="noreferrer">open it here</a>
                , approve, and come back.
              </p>
            )}
            <details className="muted small"><summary>Or paste a Plex token</summary>
              <label>
                Plex token
                <input
                  value={s.token ?? ''}
                  onChange={(e) => up({ token: e.target.value || undefined })}
                  placeholder={s.hasToken ? 'Saved. Paste a new one to replace it.' : 'X-Plex-Token'}
                  spellCheck={false}
                />
              </label>
            </details>
          </>
        ) : !useKey ? (
          <>
            <div className="two">
              <label>
                User name
                <input
                  value={s.username ?? ''} onChange={(e) => up({ username: e.target.value })} autoComplete="off"
                  autoCapitalize="none"
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={s.password ?? ''}
                  onChange={(e) => up({ password: e.target.value })}
                  placeholder={s.hasToken ? 'Saved. Enter it again to change.' : ''}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <p className="muted small">
              The password is used once to sign in and is not
              kept. <button className="link-btn small" onClick={() => setUseKey(true)}>Use an API key instead</button>
            </p>
          </>
        ) : (
          <>
            <label>
              API key
              <input
                value={s.token ?? ''}
                onChange={(e) => up({ token: e.target.value || undefined })}
                placeholder={`From ${kind.name}'s dashboard, under API keys`}
                spellCheck={false}
              />
            </label>
            <p className="muted small">
              <button className="link-btn small" onClick={() => setUseKey(false)}>
                Use a user name and password instead
              </button>
            </p>
          </>
        )}
        <div className="row">
          <button
            title="Try the address and sign-in, and list the libraries found, without saving"
            className="btn ghost"
            disabled={!s.url || !hasLogin || busy !== null}
            onClick={() => void test()}
          >
            {busy === 'test' ? 'Checking…' : 'Check connection'}
          </button>
          {found && (
            <span className="muted small">
              <Icon name="check" size={14} /> {found.name}
              {found.version ? ` · version ${found.version}` : ''}
            </span>
          )}
        </div>
        {found && (
          <>
            <label>Libraries to bring in</label>
            {!sections.length && (
              <p className="muted small">This server has no movie or TV libraries this sign-in can see.</p>
            )}
            {sections.map((x) => (
              <OnOff
                key={x.key}
                label={x.name}
                hint={x.kind === 'movies' ? 'Movies' : 'TV'}
                checked={chosen(x.key)}
                onChange={() => toggle(x.key)}
              />
            ))}
          </>
        )}
        <label>
          Name
          <input
            value={s.name ?? ''}
            onChange={(e) => setS((x) => ({ ...x, name: e.target.value }))}
            placeholder={found?.name || kind.name}
          />
        </label>
        <OnOff
          label="Show in Movies / Series"
          checked={s.enabled !== false}
          onChange={(v) => setS((x) => ({ ...x, enabled: v }))}
        />
        <div className="row end">
          {server.id && (
            <button
              className="btn danger"
              onClick={async () => {
                if (await ask(
                  `Disconnect "${server.name}"? Nothing on the media server is touched.`,
                  'Disconnect it', 'danger'
                )) {
                  await del(`/api/servers/${server.id}`)
                  bump(['libraries', 'sources', 'movies', 'series', 'groups'])
                  onClose()
                }
              }}
            >
              Disconnect
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!s.url || !hasLogin || busy !== null} onClick={() => void save()}>
            {busy === 'save' ? 'Connecting…' : server.id ? 'Save' : 'Connect'}
          </button>
        </div>
      </div>
    </div>
  )
}

function LibraryDialog ({ lib, onClose }: { lib: Partial<Library>, onClose: () => void }) {
  const [l, setL] = useState(lib)
  const [picking, setPicking] = useState<number | null>(null)
  const up = (p: Partial<Library>) => setL((x) => ({ ...x, ...p }))
  const paths = l.paths?.length ? l.paths : ['']
  // (a second press while it is saved would make another library of the same folders)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await post('/api/libraries', {
        ...l,
        name: l.name?.trim() || (l.kind === 'movies' ? 'Movies' : 'TV Shows'),
        paths: paths.filter((p) => p.trim()),
      })
      bump(['libraries', 'sources'])
      toast('Library saved. Scanning…')
      onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog" data-nav-scope>
        <CloseX onClose={onClose} />
        <h2>{lib.id ? 'Edit library' : 'Add a library'}</h2>
        {!lib.id && (
          <div className="seg wide">
            <button
              aria-pressed={l.kind === 'movies'} className={l.kind === 'movies' ? 'on' : ''}
              onClick={() => up({ kind: 'movies' })}
            >
              Movies
            </button>
            <button
              aria-pressed={l.kind === 'tv'} className={l.kind === 'tv' ? 'on' : ''}
              onClick={() => up({ kind: 'tv' })}
            >
              TV shows
            </button>
          </div>
        )}
        <label>
          Name
          <input
            value={l.name ?? ''}
            onChange={(e) => up({ name: e.target.value })}
            placeholder={l.kind === 'movies' ? 'Movies' : 'TV Shows'}
          />
        </label>
        <label>Folders on the server</label>
        {paths.map((p, i) => (
          <div key={i} className="row nowrap">
            <input
              className="grow"
              value={p}
              onChange={(e) => up({ paths: paths.map((x, j) => (j === i ? e.target.value : x)) })}
              placeholder={l.kind === 'movies' ? '/media/movies' : '/media/tv'}
              spellCheck={false}
            />
            <button
              title="Pick a folder on the server's computer"
              className="btn ghost small"
              onClick={() => setPicking(i)}
            >
              Browse…
            </button>
            {paths.length > 1 && (
              <button
                className="ib"
                onClick={() => up({ paths: paths.filter((_, j) => j !== i) })}
                aria-label="Remove folder"
                title="Take this folder out of the library (the files are not touched)"
              >
                <Icon name="close" />
              </button>
            )}
          </div>
        ))}
        <button
          title="A library can be spread over several folders or drives"
          className="btn ghost small"
          onClick={() => up({ paths: [...paths, ''] })}
        >
          <Icon name="plus" size={14} />
          Another folder
        </button>
        <OnOff label="Show in Movies / Series" checked={l.enabled !== false} onChange={(v) => up({ enabled: v })} />
        <OnOff
          label="Add new files by itself"
          hint="New, renamed and removed files show up within a few seconds; on network drives it can take up to 15 minutes. Off: the folders are only looked through every six hours, and when you press Scan."
          checked={l.watch !== false}
          onChange={(v) => up({ watch: v })}
        />
        <div className="row end">
          {lib.id && (
            <button
              className="btn danger"
              onClick={async () => {
                if (await ask(`Remove the library "${lib.name}"? Your files are not touched.`, 'Remove it', 'danger')) {
                  await del(`/api/libraries/${lib.id}`)
                  bump(['libraries', 'sources', 'movies', 'series'])
                  onClose()
                }
              }}
            >
              Remove
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy} onClick={save}>{lib.id ? 'Save' : 'Add & scan'}</button>
        </div>
        {picking !== null && (
          <FolderPicker
            start={paths[picking] || undefined}
            onPick={(p) => { up({ paths: paths.map((x, j) => (j === picking ? p : x)) }); setPicking(null) }}
            onClose={() => setPicking(null)}
          />
        )}
      </div>
    </div>
  )
}

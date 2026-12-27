// The stream limit and the extra logins of an IPTV source, inside the source dialog. One login
// that plays several streams is a number; a provider that hands out a username and password per
// stream gets a row for each of the others.

import type { Source, SourceLogin } from '@broadcastr/core/types'
import { ownLogin, loginStreams, totalStreams } from '@broadcastr/core/lib/logins'
import { Icon } from '../../ui/Icon'

const streams = (n: number) => `${n} stream${n === 1 ? '' : 's'}`

/** "3 streams at once over 2 logins", for the list of sources ('' when the source is not limited) */
export function streamSummary (s: Source): string {
  const total = totalStreams(s)
  if (!total) return ''
  const used = 1 + (s.logins ?? []).filter((l) => loginStreams(l) > 0).length
  return `${streams(total)} at once${used > 1 ? ` over ${used} logins` : ''}`
}

/** The extra logins the provider turned down at the last refresh, said plainly ('' when all are fine) */
export function loginProblems (s: Source): string {
  const bad = (s.logins ?? []).filter((l) => l.problem)
  if (!bad.length) return ''
  return bad.map((l) => `Login ${l.username} is not being used. ${l.problem}`).join(' ')
}

export function LoginsEditor ({ form, up }: { form: Source, up: (patch: Partial<Source>) => void }) {
  const logins = form.logins ?? []
  const set = (i: number, patch: Partial<SourceLogin>) =>
    up({ logins: logins.map((l, j) => j === i ? { ...l, ...patch } : l) })
  const reported = form.account?.maxConnections
  // A playlist's addresses carry a login; extra ones can only replace it when it is known which
  const playlistLogin = form.type === 'm3u' && !ownLogin({ type: 'm3u', url: form.url })
  return (
    <>
      <label>Streams at once
        <select
          value={form.maxConnections === undefined ? 'auto' : String(form.maxConnections)}
          onChange={(e) => up({ maxConnections: e.target.value === 'auto' ? undefined : Number(e.target.value) })}>
          <option value="auto">
            {reported ? `Automatic: ${streams(reported)}, as your provider reports`
              : form.type === 'xtream' ? 'Automatic: what your provider reports, otherwise 1'
              : 'Automatic: 1 stream'}
          </option>
          {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{streams(n)}</option>)}
          <option value="0">No limit</option>
        </select>
        <small className="muted">
          How many
          streams {logins.length
            ? 'this login'
            : 'your subscription'} plays at the same time. broadcastr never opens more: everyone watching
          the same channel shares one connection, and a new stream waits for a free one instead of being
          refused by the provider.
        </small>
      </label>
      <div className="dialog-section">
        <h3>More logins</h3>
        <p className="muted small">
          Some providers give a separate username and password for every stream you pay for. Add the others here and
          each new stream uses a login that is free. A login that plays several streams by itself needs nothing here.
        </p>
        {playlistLogin && logins.length > 0 && (
          <>
            <p className="muted small">
              This playlist's address doesn't show its login. Enter the username and password that appear in
              its stream addresses, so they can be swapped for another login.
            </p>
            <div className="two">
              <label>
                Username in the playlist
                <input
                  value={form.username ?? ''}
                  onChange={(e) => up({ username: e.target.value })}
                  autoComplete="off"
                />
              </label>
              <label>
                Password in the playlist
                <input
                  value={form.password ?? ''}
                  onChange={(e) => up({ password: e.target.value })}
                  type="password"
                  autoComplete="off"
                />
              </label>
            </div>
          </>
        )}
        {logins.map((l, i) => (
          <div className="login-row" key={i}>
            <input
              value={l.username}
              onChange={(e) => set(i, { username: e.target.value })}
              placeholder="Username"
              autoCapitalize="none"
              aria-label={`Username of login ${i + 2}`}
              autoComplete="off"
            />
            <input
              value={l.password}
              onChange={(e) => set(i, { password: e.target.value })}
              placeholder="Password"
              aria-label={`Password of login ${i + 2}`}
              type="password"
              autoComplete="off"
            />
            <select
              value={l.maxConnections === undefined ? 'auto' : String(l.maxConnections)}
              aria-label={`Streams at once on login ${i + 2}`}
              onChange={(e) =>
                set(i, { maxConnections: e.target.value === 'auto' ? undefined : Number(e.target.value) })}>
              <option value="auto">
                {l.account?.maxConnections ? `Auto: ${l.account.maxConnections}` : 'Auto: 1'}
              </option>
              {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{streams(n)}</option>)}
            </select>
            <button
              type="button"
              className="ib"
              onClick={() => up({ logins: logins.filter((_, j) => j !== i) })}
              aria-label={`Remove login ${i + 2}`}
            >
              <Icon name="trash" />
            </button>
            {l.problem
              ? <div className="error-text small">{l.problem} It is left unused until a refresh finds it working.</div>
              : l.account?.expires ? (
                <div className="muted small">
                  {l.account.status ?? 'Active'} · expires {new Date(l.account.expires).toLocaleDateString()}
                </div>
              )
              : null}
          </div>
        ))}
        <div className="row">
          <button
            type="button"
            className="btn ghost small"
            onClick={() => up({ logins: [...logins, { username: '', password: '' }] })}
          >
            <Icon name="plus" size={14} />
            Add a login
          </button>
        </div>
      </div>
    </>
  )
}

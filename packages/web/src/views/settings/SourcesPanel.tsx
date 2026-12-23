// Settings: the sources (providers and playlists) and how their last refresh went.

import { useRef } from 'react'
import { langName as langNameOf, regionName as regionNameOf } from '@broadcastr/core/lib/contentFilter'
import type { Source } from '@broadcastr/core/types'
import { useApp } from '../../app/state'
import { cancelImport, runImport } from '../../app/actions'
import { openDialog } from '../../app/nav'
import { Icon } from '../../ui/Icon'
import { fmtSecs } from './parts'
import { canUseFiles } from '../../shell/shell'
import { streamSummary, loginProblems } from './LoginsEditor'
import { catchupText } from './ProviderOffers'

export function SourcesSettings () {
  // only IPTV here: library folders and media servers have their own places
  const sources = useApp((s) => s.sources).filter((x) => x.type === 'xtream' || x.type === 'm3u')
  const imports = useApp((s) => s.imports)
  return (
    <section className="card-section">
      <div className="section-head">
        <h2>Playlists &amp; logins</h2>
        <button
          title="Add an Xtream Codes login or an M3U playlist from your provider"
          className="btn"
          onClick={() => openDialog({ kind: 'source' })}
        >
          <Icon name="plus" size={16} />
          Add source
        </button>
      </div>
      <p className="muted">
        Xtream Codes logins and M3U playlists. They're shared by every profile on this server, and logins stay
        on the server: devices only ever get Broadcastr links.
      </p>
      {!sources.length && (
        <div className="empty-card"><p>No sources yet. Add an Xtream Codes login or an M3U playlist URL/file.</p></div>
      )}
      {sources.map((s) => <SourceRow key={s.id} source={s} imp={imports[s.id]} />)}
    </section>
  )
}

function SourceRow ({ source: s, imp }: {
  source: Source
  imp?: { phase: string, percent?: number, detail?: string, kind: string }
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  return (
    <div className={'source-row' + (s.enabled ? '' : ' disabled')}>
      <div className="source-main">
        <div className="source-name">
          <span className="tag">{s.type === 'xtream' ? 'Xtream' : 'M3U'}</span> {s.name}
        </div>
        <div className="muted small">
          {s.counts
            ? `${s.counts.live.toLocaleString()} channels · ${s.counts.movie.toLocaleString()} movies · ${s.counts.series.toLocaleString()} series`
            : 'Not loaded yet'}
          {s.lastSync
            ? ` · updated ${new Date(s.lastSync).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
            : ''}
          {s.lastImportMs ? ` · loaded in ${fmtSecs(s.lastImportMs)}` : ''}
          {s.account?.expires ? ` · account expires ${new Date(s.account.expires).toLocaleDateString()}` : ''}
          {streamSummary(s) ? ` · ${streamSummary(s)}` : ''}
          {s.offers?.live?.catchup ? ` · ${catchupText(s.offers.live)}` : ''}
        </div>
        {s.filter?.enabled
          ? (
            <div className="muted small">
              Filter: {s.filter.langs.map(langNameOf).join(', ') || 'any language'}
              {s.filter.regions.length ? ` · ${s.filter.regions.map(regionNameOf).join(', ')}` : ''}
              {s.skipped ? ` · ${s.skipped.toLocaleString()} items skipped` : ''}
            </div>
          )
          : s.catalog && s.catalog.length > 40 ? (
            <div className="small hint row">
              <span>{s.catalog.length.toLocaleString()} groups. Keep only the languages you watch:</span>
              <button className="btn ghost small" onClick={() => openDialog({ kind: 'filter', id: s.id })}>
                Set up the smart filter
              </button>
            </div>
          )
          : null}
        {s.status && !imp && <div className="error-text small">{s.status}</div>}
        {loginProblems(s) && <div className="error-text small">{loginProblems(s)}</div>}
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
        {imp
          ? (
            <button
              title="Stop loading. What was already loaded stays."
              className="btn ghost"
              onClick={() => cancelImport(s.id)}
            >
              Cancel
            </button>
          )
          : <>
              {s.type === 'm3u' && !s.url
                ? canUseFiles && (
                  <button
                    title="Choose a newer copy of the playlist file from this device"
                    className="btn ghost"
                    onClick={() => fileInput.current?.click()}
                  >
                    <Icon name="refresh" size={16} />
                    Load file
                  </button>
                )
                : (
                  <button
                    title="Fetch the channel, movie and series lists from your provider again. Favourites and settings are kept."
                    className="btn ghost"
                    onClick={() => runImport(s.id)}
                  >
                    <Icon name="refresh" size={16} />
                    Refresh
                  </button>
                )}
            </>}
        <button
          className="btn ghost"
          onClick={() => openDialog({ kind: 'filter', id: s.id })}
          title="Keep only the languages, regions and groups you watch. A big provider list loads faster and is easier to browse."
        >
          Filter
          {s.filter?.enabled ? ' ✓' : ''}
        </button>
        <button
          title="Edit this source: its login, stream limit and extra logins"
          className="ib"
          onClick={() => openDialog({ kind: 'source', id: s.id })}
          aria-label="Edit source"
        >
          <Icon name="edit" />
        </button>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".m3u,.m3u8,.txt,.gz"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) runImport(s.id, { file: f })
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}

// Settings: the TV guides there are, and the free ones to add. (How the guide looks is in GuideLooks.tsx.)

import { useState, useRef } from 'react'
import { FREE_GUIDES, type FreeGuide } from '@broadcastr/core/lib/freeGuides'
import { uid } from '@broadcastr/core/lib/util'
import { ShiftSelect, shiftWords } from '../../ui/TimeShift'
import type { EpgSource } from '@broadcastr/core/types'
import { toast, useApp } from '../../app/state'
import {
  saveEpgSource, moveEpgSource, cancelImport, runEpgImport, deleteEpgSource,
} from '../../app/actions'
import { userCountry } from '../../lib/region'
import { Icon } from '../../ui/Icon'
import { canUseFiles } from '../../shell/shell'
import { ask } from '../../ui/ask'
import { Toggle, fmtSecs, hostName } from './parts'

/** Free guides by country: on with one press, for when the provider's own is poor */
function FreeGuides ({ guides }: { guides: EpgSource[] }) {
  const countries = [...new Set(FREE_GUIDES.map((g) => g.country))]
  const home = userCountry()
  const [country, setCountry] = useState(countries.includes(home) ? home : 'US')
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  const add = async (g: FreeGuide) => {
    // Ahead of the provider's guide: these reach days further. Channels they don't have still use the next one.
    const order = g.backup ? guides.length : Math.min(0, ...guides.map((x) => x.order)) - 1
    await saveEpgSource({ id: uid(), name: g.name, enabled: true, order, url: g.url }, { refresh: true })
    toast(`${g.name}: loading. Your channels pick it up by themselves.`)
  }
  return (
    <div className="free-guides">
      <div className="row">
        <h3 className="grow">Free guides</h3>
        <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country of the free guides">
          {countries.map((c) => <option key={c} value={c}>{names.of(c)}</option>)}
        </select>
      </div>
      <p className="muted small">
        Made by volunteers, and often better than a provider’s. They are fetched once a day. Each is used only
        for channels from its own country, so add one for every country you watch channels from.
      </p>
      {FREE_GUIDES.filter((g) => g.country === country).map((g) => {
        const on = guides.some((x) => x.url === g.url)
        return (
          <div key={g.url} className="free-guide">
            <div className="grow">
              <div>{g.name}</div>
              <div className="muted small">
                {g.about ?? 'National channels, about three days ahead, with descriptions and pictures.'}
              </div>
            </div>
            {/* (not `disabled`: that would take the highlight away from under a controller) */}
            <button
              className="btn ghost"
              aria-disabled={on}
              onClick={() => { if (!on) void add(g) }}
              title={on ? 'Already in your list below' : 'Add this guide to your list'}
            >
              <Icon name={on ? 'check' : 'plus'} size={16} />{on ? 'Added' : 'Add'}
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function GuideSettings () {
  const guides = useApp((s) => s.epgSources)
  const imports = useApp((s) => s.imports)
  const [url, setUrl] = useState('')
  const files = useRef<HTMLInputElement>(null)

  const addUrl = async () => {
    const u = url.trim()
    if (!/^https?:\/\//i.test(u)) { toast('Enter a guide URL starting with http:// or https://', 'error'); return }
    const epg: EpgSource = {
      id: uid(),
      name: hostName(u)
        + decodeURIComponent(new URL(u).pathname.split('/').pop() ? ' · ' + new URL(u).pathname.split('/').pop() : ''),
      enabled: true,
      order: guides.length,
      url: u,
    }
    await saveEpgSource(epg, { refresh: true })
    setUrl('')
  }

  // "Load file" on a file-based guide: pick a newer copy of the XMLTV file and re-import it
  const reloadInput = useRef<HTMLInputElement>(null)
  const reloadTarget = useRef<string | null>(null)
  const reloadFile = async (f: File) => {
    const g = guides.find((x) => x.id === reloadTarget.current)
    reloadTarget.current = null
    if (!g) return
    await saveEpgSource(
      { ...g, name: g.name === g.fileName ? f.name : g.name, fileName: f.name, status: undefined },
      { file: f }
    )
  }

  const addFiles = async (list: FileList) => {
    let order = guides.length
    for (const f of Array.from(list)) {
      const epg: EpgSource = { id: uid(), name: f.name, enabled: true, order: order++, fileName: f.name }
      await saveEpgSource(epg, { file: f })
    }
  }

  return (
    <section className="card-section">
      <div className="section-head">
        <h2>TV guides (XMLTV)</h2>
      </div>
      <p className="muted">
        Add as many XMLTV guides as you
        like: {canUseFiles ? 'URLs or files from this device' : 'by their web address'} (
        <code>.xml</code> or <code>.xml.gz</code>
        ).
        Channels are matched by tvg-id, or by name when the playlist has none. When several guides cover a
        channel, the one
        <b> higher in this list
        </b> wins, unless it has no programmes for it. Only programmes for your channels are kept, so big
        guides stay fast.
        Event channels get their guide from their own name, when it says the day and time.
      </p>
      <FreeGuides guides={guides} />
      {!guides.length && (
        <div className="empty-card">
          <p>No guides yet. Xtream logins and playlists that name a guide add theirs automatically.</p>
        </div>
      )}
      {guides.map((g, i) => {
        const imp = imports['epg:' + g.id]
        return (
          <div key={g.id} className={'source-row' + (g.enabled ? '' : ' disabled')}>
            <div className="source-main">
              <div className="source-name">
                <span className="tag">
                  {g.ownerSourceId ? 'Provider' : g.file || g.fileName ? 'File' : 'URL'}
                </span> {g.name}
              </div>
              <div className="muted small">
                {g.lastSync
                  ? `${(g.channels ?? 0).toLocaleString()} of your channels · ${(g.programmes ?? 0).toLocaleString()} programmes · updated ${new Date(g.lastSync).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${g.lastImportMs ? ` · loaded in ${fmtSecs(g.lastImportMs)}` : ''}`
                  : 'Not loaded yet'}
              </div>
              <label className="gp-shift small">
                Times
                <ShiftSelect
                  value={g.shift ?? 0}
                  label={`Times of ${g.name}`}
                  disabled={!!imp}
                  onChange={(shift) => void saveEpgSource({ ...g, shift })}
                />
                {!!g.shift && (
                  <span className="muted">
                    Every programme of this guide is shown {shiftWords(g.shift).toLowerCase()}.
                  </span>
                )}
              </label>
              {g.status && !imp && <div className="error-text small">{g.status}</div>}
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
                className="ib"
                disabled={i === 0}
                onClick={() => moveEpgSource(g.id, -1)}
                aria-label="Higher priority"
                title="Move up. When two guides cover the same channel, the one higher in this list is used."
              >
                <Icon name="up" />
              </button>
              <button
                className="ib"
                disabled={i === guides.length - 1}
                onClick={() => moveEpgSource(g.id, 1)}
                aria-label="Lower priority"
                title="Move down. When two guides cover the same channel, the one higher in this list is used."
              >
                <Icon name="down" />
              </button>
              <Toggle
                label={`Use ${g.name}`}
                title="Off: this guide is kept but its programmes are not shown or refreshed"
                checked={g.enabled}
                onChange={(v) => void saveEpgSource({ ...g, enabled: v })}
              />
              {imp
                ? (
                  <button
                    title="Stop loading this guide"
                    className="btn ghost"
                    onClick={() => cancelImport('epg:' + g.id)}
                  >
                    Cancel
                  </button>
                )
                : (g.file || g.fileName) && !g.url
                  ? <>
                      {canUseFiles && (
                        <button
                          className="btn ghost"
                          onClick={() => { reloadTarget.current = g.id; reloadInput.current?.click() }}
                          title={`Choose a newer copy of ${g.fileName ?? 'the file'}`}
                        >
                          <Icon name="refresh" size={16} />
                          Load file
                        </button>
                      )}
                      <button
                        className="ib"
                        onClick={() => runEpgImport(g.id)}
                        title="Re-read the copy kept on the server"
                        aria-label="Re-read saved file"
                      >
                        <Icon name="refresh" />
                      </button>
                    </>
                  : (
                    <button
                      title="Fetch this guide again now (it also refreshes by itself)"
                      className="btn ghost"
                      onClick={() => runEpgImport(g.id)}
                    >
                      <Icon name="refresh" size={16} />
                      Refresh
                    </button>
                  )}
              {!g.ownerSourceId && (
                <button
                  className="ib"
                  onClick={async () => {
                    if (await ask(`Remove guide "${g.name}"?`, 'Remove it')) deleteEpgSource(g.id)
                  }}
                  aria-label="Remove guide"
                  title="Remove this guide and its programmes"
                >
                  <Icon name="trash" />
                </button>
              )}
            </div>
          </div>
        )
      })}
      <div className="row">
        <input
          className="grow"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/guide.xml.gz"
          inputMode="url"
          onKeyDown={(e) => { if (e.key === 'Enter') addUrl() }} aria-label="Guide URL"
        />
        <button
          title="Add an XMLTV guide from a web address (.xml or .xml.gz)"
          className="btn"
          onClick={addUrl}
          disabled={!url.trim()}
        >
          <Icon name="plus" size={16} />
          Add URL
        </button>
        {canUseFiles && (
          <button
            title="Add XMLTV guide files from this device. They are copied to the server."
            className="btn ghost"
            onClick={() => files.current?.click()}
          >
            <Icon name="plus" size={16} />
            Add files…
          </button>
        )}
        <input
          ref={files}
          type="file"
          hidden
          multiple
          accept=".xml,.gz,.xmltv,application/xml,text/xml,application/gzip"
          onChange={(e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = '' }}
        />
      </div>
      <input ref={reloadInput} type="file" hidden accept=".xml,.gz,.xmltv,application/xml,text/xml,application/gzip"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) reloadFile(f); else reloadTarget.current = null
          e.target.value = ''
        }} />
      <p className="muted small">
        Guide files are kept on the server, so the guide keeps working and the small ↻ re-reads the saved copy.
        {canUseFiles && <> Use <b>Load file</b> to pick a newer version of the file (same as playlist files).</>}
      </p>
    </section>
  )
}

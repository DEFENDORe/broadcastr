// Smart content filter UI: choose languages/regions, then review every group with a live preview.

import { useMemo, useState, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { UNCATEGORIZED } from '@broadcastr/core/types'
import {
  analyzeGroup, keepGroup, langName, regionName, COMMON_LANGS, COMMON_REGIONS, defaultPrefs, type FilterPrefs,
} from '@broadcastr/core/lib/contentFilter'
import { errMsg } from '@broadcastr/core/lib/util'
import { toast, useApp } from '../../app/state'
import { saveSource, runImport } from '../../app/actions'
import { closeDialog } from '../../app/nav'
import { OnOff } from './parts'
import { Icon } from '../../ui/Icon'
import { SearchField } from '../../ui/SearchField'
import { CloseX } from '../../ui/CloseX'

function Chips ({ all, selected, label, onChange }: {
  all: string[]
  selected: string[]
  label: (c: string) => string
  onChange: (v: string[]) => void
}) {
  const [more, setMore] = useState(false)
  const shown = more ? all : all.filter((c, i) => i < 10 || selected.includes(c))
  return (
    <div className="chips">
      {shown.map((c) => {
        const on = selected.includes(c)
        return (
          <button key={c} type="button" className={'fchip' + (on ? ' on' : '')} aria-pressed={on}
            onClick={() => onChange(on ? selected.filter((x) => x !== c) : [...selected, c])}>
            {on && <Icon name="check" size={14} />}{label(c)}
          </button>
        )
      })}
      {all.length > 10 && (
        <button type="button" className="fchip more" onClick={() => setMore((m) => !m)}>
          {more ? 'Fewer' : 'More…'}
        </button>
      )}
    </div>
  )
}

/**
 * Words separated by commas. The text stays as it is typed until the box is left: tidied with every key, a comma
 * or a space was gone before the next letter came, and two words were one that is in no group's name.
 */
function Words ({ label, words, placeholder, onChange }: {
  label: string
  words: string[]
  placeholder: string
  onChange: (words: string[]) => void
}) {
  const [text, setText] = useState<string | null>(null)
  return (
    <label>
      {label}
      <input
        value={text ?? words.join(', ')}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value)
          onChange(e.target.value.split(',').map((w) => w.trim()).filter(Boolean))
        }}
        onBlur={() => setText(null)}
      />
    </label>
  )
}

/** The language/region/switches part (used when adding a source and in the manager). */
export function FilterPrefsEditor ({ prefs, onChange, brief }: {
  prefs: FilterPrefs
  onChange: (p: FilterPrefs) => void
  /** without the finer points (first run) */
  brief?: boolean
}) {
  const up = (patch: Partial<FilterPrefs>) => onChange({ ...prefs, ...patch })
  const langs = [...new Set([...COMMON_LANGS, ...prefs.langs])]
  const regions = [...new Set([...COMMON_REGIONS, ...prefs.regions])]
  return (
    <div className="filter-prefs">
      <OnOff
        label="Smart filter"
        hint="Only import what you want: faster loading, tidier lists."
        checked={prefs.enabled}
        onChange={(v) => up({ enabled: v })}
      />
      {prefs.enabled && (
        <>
          <div className="filter-row"><div className="filter-label">Languages</div>
            <Chips all={langs} selected={prefs.langs} label={langName} onChange={(v) => up({ langs: v })} /></div>
          <div className="filter-row">
            <div className="filter-label">
              Regions <span className="muted small">for country-tagged groups (US|, CA|, UK|…)</span>
            </div>
            <Chips all={regions} selected={prefs.regions} label={regionName} onChange={(v) => up({ regions: v })} />
          </div>
          <OnOff
            label="Keep groups without a language tag"
            hint="Such as NETFLIX MOVIES, 24/7 channels, sports events, or several languages together."
            checked={prefs.unlabeled}
            onChange={(v) => up({ unlabeled: v })}
          />
          <OnOff label="Keep adult groups" checked={prefs.adult} onChange={(v) => up({ adult: v })} />
          {!brief && <div className="two">
            <Words
              label="Always keep groups containing" words={prefs.includeWords} placeholder="e.g. ppv, nhl"
              onChange={(includeWords) => up({ includeWords })}
            />
            <Words
              label="Always hide groups containing" words={prefs.excludeWords} placeholder="e.g. 4k, raw"
              onChange={(excludeWords) => up({ excludeWords })}
            />
          </div>}
        </>
      )}
    </div>
  )
}

/** Full manager: preferences + every group with what the filter decided, overridable per group. */
export function FilterDialog ({ id }: { id: string }) {
  const source = useApp((s) => s.sources.find((x) => x.id === id))
  const [prefs, setPrefs] = useState<FilterPrefs>(() => source?.filter ?? { ...defaultPrefs(), enabled: false })
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState<'all' | 'kept' | 'hidden'>('all')
  const catalog = source?.catalog ?? []

  const rows = useMemo(() => catalog.map((g) => {
    const info = analyzeGroup(g.name)
    const auto = keepGroup(g.name, info, { ...prefs, overrides: {} })
    const keep = g.name in prefs.overrides ? prefs.overrides[g.name] : auto
    return { ...g, info, auto, keep, overridden: g.name in prefs.overrides }
  }), [catalog, prefs])
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return rows.filter((r) =>
      (show === 'all' || (show === 'kept') === r.keep)
        && (!s || r.name.toLowerCase().includes(s) || r.info.label.toLowerCase().includes(s)))
  }, [rows, q, show])
  const keptGroups = rows.filter((r) => r.keep).length
  const keptItems = rows.reduce((n, r) => n + (r.keep ? r.count : 0), 0)
  const totalItems = rows.reduce((n, r) => n + r.count, 0)

  const toggle = (name: string, auto: boolean, keep: boolean) => {
    const overrides = { ...prefs.overrides }
    if (!keep === auto) delete overrides[name]
    else overrides[name] = !keep
    setPrefs({ ...prefs, overrides })
  }
  const setAll = (keep: boolean) => {
    const overrides = { ...prefs.overrides }
    for (const r of filtered) { if (keep === r.auto) delete overrides[r.name]; else overrides[r.name] = keep }
    setPrefs({ ...prefs, overrides })
  }

  const parent = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parent.current,
    estimateSize: () => 44,
    overscan: 10,
  })

  if (!source) return null
  const apply = async () => {
    if (busy) return
    setBusy(true)
    try { await saveSource({ ...source, filter: prefs }) } catch (e) {
      toast(errMsg(e), 'error')
      setBusy(false)
      return
    }
    closeDialog()
    if (source.type === 'xtream' || source.url) runImport(source.id)
  }

  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog wide" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Content filter · {source.name}</h2>
        <FilterPrefsEditor prefs={prefs} onChange={setPrefs} />
        {catalog.length > 0 ? (
          <>
            <div className="filter-summary">
              Keeping <b>{keptGroups.toLocaleString()}</b> of {rows.length.toLocaleString()} groups ·{' '}
              <b>{keptItems.toLocaleString()}</b> of {totalItems.toLocaleString()} items (
              {totalItems ? Math.round((keptItems / totalItems) * 100) : 0}
              %)
              {Object.keys(prefs.overrides).length > 0 && (
                <> · {Object.keys(prefs.overrides).length} hand-picked <button
                  className="btn ghost small"
                  onClick={() => setPrefs({ ...prefs, overrides: {} })}
                  title="Forget the groups you ticked or unticked by hand and go back to what the languages and regions above choose"
                >
                  Reset
                </button>
                </>
              )}
            </div>
            <div className="row">
              <SearchField
                className="grow"
                value={q}
                onChange={setQ}
                placeholder="Search groups or tags (e.g. canada, french)"
              />
              <div className="seg">
                {(['all', 'kept', 'hidden'] as const).map((k) => (
                  <button
                    key={k} aria-pressed={show === k} className={show === k ? 'on' : ''}
                    onClick={() => setShow(k)}
                  >
                    {k === 'all' ? 'All' : k === 'kept' ? 'Kept' : 'Hidden'}
                  </button>
                ))}
              </div>
              <button
                title="Keep every group in the list below (what your search and the All / Kept / Hidden switch are showing)"
                className="btn ghost"
                onClick={() => setAll(true)}
              >
                Keep shown
              </button>
              <button
                title="Hide every group in the list below (what your search and the All / Kept / Hidden switch are showing)"
                className="btn ghost"
                onClick={() => setAll(false)}
              >
                Hide shown
              </button>
            </div>
            <div className="group-table" ref={parent}>
              <div style={{ height: v.getTotalSize(), position: 'relative' }}>
                {v.getVirtualItems().map((vi) => {
                  const r = filtered[vi.index]
                  return (
                    <label
                      key={vi.key}
                      className={'gt-row' + (r.keep ? ' kept' : '')}
                      style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
                    >
                      <input type="checkbox" checked={r.keep} onChange={() => toggle(r.name, r.auto, r.keep)} />
                      <span className="gt-name">
                        {r.name || UNCATEGORIZED}
                        {r.kind && <span className="tag">{r.kind}</span>}
                      </span>
                      <span className="gt-label">
                        {r.info.label}
                        {r.overridden && <span className="tag">hand-picked</span>}
                      </span>
                      <span className="gt-count">{r.count.toLocaleString()}</span>
                    </label>
                  )
                })}
              </div>
            </div>
          </>
        ) : (
          <p className="muted">The full list of groups appears here after the first import.</p>
        )}
        <div className="row end">
          <button className="btn ghost" onClick={closeDialog}>Cancel</button>
          <button
            className="btn"
            onClick={() => void apply()}
            disabled={busy}
            title="Save the filter. The source is loaded again so hidden groups are left out; nothing is deleted at your provider."
          >
            {source.type === 'xtream' || source.url ? 'Save & reload' : 'Save'}
          </button>
        </div>
        {source.type === 'm3u' && !source.url && (
          <p className="muted small">This source is a file: load it again from Settings to apply the filter.</p>
        )}
      </div>
    </div>
  )
}


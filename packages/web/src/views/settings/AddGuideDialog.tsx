// Adding a TV guide: one of the free ones, by country, or your own by its address or as a file. The list of the
// guides there are is GuidePanel.tsx.

import { useRef, useState } from 'react'
import { FREE_GUIDES, type FreeGuide } from '@broadcastr/core/lib/freeGuides'
import { errMsg, uid } from '@broadcastr/core/lib/util'
import type { EpgSource } from '@broadcastr/core/types'
import { toast, useApp } from '../../app/state'
import { saveEpgSource } from '../../app/actions'
import { closeDialog } from '../../app/nav'
import { userCountry } from '../../lib/region'
import { canUseFiles } from '../../shell/shell'
import { CloseX } from '../../ui/CloseX'
import { Icon } from '../../ui/Icon'
import { hostName } from './parts'

export const GUIDE_FILES = '.xml,.gz,.xmltv,application/xml,text/xml,application/gzip'

/** Free guides by country: on with one press, for when the provider's own is poor */
function FreeGuides ({ guides }: { guides: EpgSource[] }) {
  const countries = [...new Set(FREE_GUIDES.map((g) => g.country))]
  const home = userCountry()
  const [country, setCountry] = useState(countries.includes(home) ? home : 'US')
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  // (it is among the guides only once their list has come again: pressed twice before that, it was added twice)
  const [adding, setAdding] = useState<string[]>([])
  const add = async (g: FreeGuide) => {
    setAdding((a) => [...a, g.url])
    // Ahead of the provider's guide: these reach days further. Channels they don't have still use the next one.
    const order = g.backup ? guides.length : Math.min(0, ...guides.map((x) => x.order)) - 1
    try {
      await saveEpgSource({ id: uid(), name: g.name, enabled: true, order, url: g.url }, { refresh: true })
    } catch (e) { toast(errMsg(e), 'error'); return } finally { setAdding((a) => a.filter((u) => u !== g.url)) }
    toast(`${g.name}: loading. Your channels pick it up by themselves.`)
  }
  return (
    <section className="ag-part">
      <div className="row">
        <h3 className="grow">Free guides</h3>
        <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country of the free guides">
          {countries.map((c) => <option key={c} value={c}>{names.of(c)}</option>)}
        </select>
      </div>
      <p className="muted small">
        Made by volunteers, and often better than a provider’s. Each is used only for channels from its own
        country, so add one for every country you watch channels from.
      </p>
      <div className="ag-free">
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
                className="btn ghost" data-nav
                aria-disabled={on || adding.includes(g.url)}
                onClick={() => { if (!on && !adding.includes(g.url)) void add(g) }}
                title={on ? 'Already among your guides' : 'Add this guide'}
              >
                <Icon name={on ? 'check' : 'plus'} size={16} />{on ? 'Added' : 'Add'}
              </button>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function AddGuideDialog () {
  const guides = useApp((s) => s.epgSources)
  const [url, setUrl] = useState('')
  const files = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const addUrl = async () => {
    const u = url.trim()
    if (busy) return
    let last: string
    try {
      if (!/^https?:\/\//i.test(u)) throw new Error('another kind of address')
      last = new URL(u).pathname.split('/').pop() ?? ''
    } catch { toast('Enter a guide URL starting with http:// or https://', 'error'); return }
    // (a name with a % in it that stands for nothing is left as it is)
    try { last = decodeURIComponent(last) } catch { /* as it was typed */ }
    setBusy(true)
    try {
      await saveEpgSource(
        { id: uid(), name: hostName(u) + (last ? ' · ' + last : ''), enabled: true, order: guides.length, url: u },
        { refresh: true }
      )
      closeDialog()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const addFiles = async (list: File[]) => {
    if (busy) return
    let order = guides.length
    setBusy(true)
    try {
      for (const f of list) {
        await saveEpgSource({ id: uid(), name: f.name, enabled: true, order: order++, fileName: f.name }, { file: f })
      }
      closeDialog()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog add-guide" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Add a guide</h2>
        <FreeGuides guides={guides} />
        <section className="ag-part">
          <h3>Your own (XMLTV)</h3>
          <p className="muted small">
            A guide’s web address{canUseFiles ? ', or a file from this device' : ''}: <code>.xml</code> or{' '}
            <code>.xml.gz</code>. Only programmes for your channels are kept, so a big guide stays fast.
          </p>
          <div className="row">
            <input
              className="grow"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/guide.xml.gz"
              inputMode="url"
              onKeyDown={(e) => { if (e.key === 'Enter') void addUrl() }} aria-label="Guide URL"
            />
            <button className="btn" onClick={() => void addUrl()} disabled={!url.trim() || busy}>
              <Icon name="plus" size={16} />Add
            </button>
          </div>
          {canUseFiles && (
            <button
              title="Add XMLTV guide files from this device. They are copied to the server."
              className="btn ghost ag-file"
              onClick={() => files.current?.click()}
            >
              <Icon name="plus" size={16} />Add files…
            </button>
          )}
          <input
            ref={files} type="file" hidden multiple accept={GUIDE_FILES}
            onChange={(e) => {
              // (a list of its own: the box's goes with what is taken out of it)
              const list = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (list.length) void addFiles(list)
            }}
          />
        </section>
        <div className="row end">
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}

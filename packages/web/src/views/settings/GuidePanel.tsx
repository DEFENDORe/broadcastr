// Settings: the TV guides there are, one short line each, in the order they are used: put in order like every
// list here (a handle for the mouse, and buttons: views/groups/Arrange.tsx). What is done less often
// (a guide's times, taking it away) opens under its line; adding one is a dialog (AddGuideDialog.tsx). How the
// guide looks is in GuideLooks.tsx.

import { useLayoutEffect, useRef, useState } from 'react'
import { FREE_GUIDES } from '@broadcastr/core/lib/freeGuides'
import { ShiftSelect, shiftWords } from '../../ui/TimeShift'
import type { EpgSource } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { toast, useApp } from '../../app/state'
import {
  saveEpgSource, orderEpgSources, cancelImport, runEpgImport, deleteEpgSource,
} from '../../app/actions'
import { openDialog } from '../../app/nav'
import { Icon } from '../../ui/Icon'
import { canUseFiles } from '../../shell/shell'
import { ask } from '../../ui/ask'
import { Grip, Moves } from '../groups/Arrange'
import { dragLine } from '../groups/dragLine'
import { GUIDE_FILES } from './AddGuideDialog'
import { Toggle, fmtSecs } from './parts'

const FREE = new Set(FREE_GUIDES.map((g) => g.url))
/** Where a guide comes from, in a word */
const kindOf = (g: EpgSource) =>
  g.ownerSourceId ? 'Provider' : g.url && FREE.has(g.url) ? 'Free' : g.file || g.fileName ? 'File' : 'URL'
const when = (t: number) =>
  new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function GuideRow ({ g, i, count, dragged, grab, move, onLoadFile }: {
  g: EpgSource, i: number, count: number, dragged: boolean
  grab: (e: React.PointerEvent, id: string) => void
  move: (i: number, to: number, button: string) => void
  onLoadFile: (id: string) => void
}) {
  const imp = useApp((s) => s.imports['epg:' + g.id])
  const [open, setOpen] = useState(false)
  const ownFile = !!(g.file || g.fileName) && !g.url
  return (
    <div className={'gd-row' + (g.enabled ? '' : ' disabled') + (dragged ? ' dragged' : '')} data-line={g.id}>
      <div className="gd-line">
        <Grip id={g.id} grab={grab} />
        <span className="gd-place">{i + 1}</span>
        <div className="gd-main">
          <div className="gd-name"><span className="tag">{kindOf(g)}</span><span>{g.name}</span></div>
          <div className="muted small gd-about">
            {imp
              ? `${imp.phase}${imp.detail ? ` · ${imp.detail}` : ''}`
              : g.status
                ? <span className="error-text">{g.status}</span>
                : g.lastSync
                  ? `${(g.channels ?? 0).toLocaleString()} channels · ${(g.programmes ?? 0).toLocaleString()} programmes`
                    + ` · ${when(g.lastSync)}` + (g.shift ? ` · ${shiftWords(g.shift).toLowerCase()}` : '')
                  : 'Not loaded yet'}
          </div>
          {imp && (
            <div className={'bar' + (imp.percent === undefined ? ' indeterminate' : '')}>
              <div style={{ width: `${imp.percent ?? 30}%` }} />
            </div>
          )}
        </div>
        {/* (higher in the list is used first, where two guides have the same channel) */}
        <Moves name={g.name} i={i} from={0} to={count - 1} move={move} />
        <Toggle
          label={`Use ${g.name}`}
          title="Off: this guide is kept but its programmes are not shown or refreshed"
          checked={g.enabled}
          onChange={(v) => void saveEpgSource({ ...g, enabled: v })}
        />
        <button
          className="ib" data-nav aria-expanded={open} onClick={() => setOpen((o) => !o)}
          aria-label={`More about ${g.name}`} title="Its times, reading it again, taking it away"
        >
          <Icon name={open ? 'up' : 'more'} />
        </button>
      </div>
      {open && (
        <div className="gd-more">
          <label className="gp-shift small">
            Times
            <ShiftSelect
              value={g.shift ?? 0}
              label={`Times of ${g.name}`}
              disabled={!!imp}
              onChange={(shift) => void saveEpgSource({ ...g, shift })}
            />
          </label>
          {g.lastImportMs && !imp ? <span className="muted small">Read in {fmtSecs(g.lastImportMs)}</span> : null}
          <span className="grow" />
          {imp
            ? <button className="btn ghost small" onClick={() => cancelImport('epg:' + g.id)}>Stop loading</button>
            : (
              <>
                {ownFile && canUseFiles && (
                  <button
                    className="btn ghost small" onClick={() => onLoadFile(g.id)}
                    title={`Choose a newer copy of ${g.fileName ?? 'the file'}`}
                  >
                    Load a newer file…
                  </button>
                )}
                <button
                  className="btn ghost small" onClick={() => runEpgImport(g.id)}
                  title={ownFile ? 'Read the copy kept on the server again' : 'Fetch it again now (it also refreshes by itself)'}
                >
                  <Icon name="refresh" size={15} />Refresh
                </button>
              </>
            )}
          {!g.ownerSourceId && (
            <button
              className="btn ghost small"
              onClick={async () => {
                if (await ask(`Remove guide "${g.name}"?`, 'Remove it', 'danger')) deleteEpgSource(g.id)
              }}
              title="Remove this guide and its programmes"
            >
              <Icon name="trash" size={15} />Remove
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function GuideSettings () {
  const given = useApp((s) => s.epgSources)
  // The order as it was just pressed or is being dragged, until the server's is here
  const [mine, setMine] = useState<string[] | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const guides = mine
    ? [...given].sort((a, b) => (mine.indexOf(a.id) + 1 || 1e9) - (mine.indexOf(b.id) + 1 || 1e9))
    : given
  const box = useRef<HTMLDivElement>(null)
  const moved = useRef<{ id: string, button: string } | null>(null)
  // (the line that moved keeps the highlight, on the button that moved it)
  useLayoutEffect(() => {
    const m = moved.current
    if (!m) return
    moved.current = null
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(m.id)}"]`)
    const button = row?.querySelector<HTMLButtonElement>(`[data-move="${m.button}"]:not(:disabled)`)
      ?? row?.querySelector<HTMLButtonElement>('[data-move]:not(:disabled)')
    button?.focus({ preventScroll: true })
  }, [guides.map((g) => g.id).join()]) // eslint-disable-line react-hooks/exhaustive-deps
  const keep = (ids: string[]) => {
    setMine(ids)
    orderEpgSources(ids).catch((e) => toast(errMsg(e), 'error')).then(() => setMine(null))
  }
  const move = (i: number, to: number, button: string) => {
    if (to === i) return
    const ids = guides.map((g) => g.id)
    const [id] = ids.splice(i, 1)
    ids.splice(to, 0, id)
    moved.current = { id, button }
    keep(ids)
  }
  const grab = (e: React.PointerEvent, id: string) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !box.current) return
    e.preventDefault()
    const before = mine
    setDragged(id)
    dragLine(
      box.current, id, e.clientY, new Map(guides.map((g) => [g.id, ''])),
      (ids) => setMine(ids),
      (ids) => { setDragged(null); if (ids) keep(ids); else setMine(before) }
    )
  }
  // "Load a newer file" on a guide that is a file: pick it, and it is read in the old one's place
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
  return (
    <section className="card-section">
      <div className="section-head">
        <h2>TV guides</h2>
        <button
          className="btn" title="A free guide for your country, or your own by its address or as a file"
          onClick={() => openDialog({ kind: 'addGuide' })}
        >
          <Icon name="plus" size={16} />Add guide
        </button>
      </div>
      <p className="muted small gd-intro">
        A channel takes its programmes from the first guide in this list that has some for it. Event channels get
        theirs from their own name, when it says the day and time.
      </p>
      {!guides.length && (
        <div className="empty-card">
          <p>No guides yet. Xtream logins and playlists that name a guide add theirs automatically.</p>
        </div>
      )}
      <div className="gd-list" data-nav-lines ref={box}>
        {guides.map((g, i) => (
          <GuideRow
            key={g.id} g={g} i={i} count={guides.length} dragged={g.id === dragged} grab={grab} move={move}
            onLoadFile={(id) => { reloadTarget.current = id; reloadInput.current?.click() }}
          />
        ))}
      </div>
      <input ref={reloadInput} type="file" hidden accept={GUIDE_FILES}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void reloadFile(f); else reloadTarget.current = null
          e.target.value = ''
        }} />
    </section>
  )
}

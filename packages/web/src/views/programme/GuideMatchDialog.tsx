// Giving a channel another guide, when the one it has is wrong. Each guide channel says what it has on now: the
// one that has what the channel is showing is the right one.

import { useState, useMemo } from 'react'
import type { Channel } from '@broadcastr/core/types'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { useCouch } from '../../input/couch'
import { useStore } from '../../lib/store'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import { backend } from '../../backend'
import type { OnNow } from '../../backend/types'
import { programmeAt } from '../../guide/epg'
import { versionIds } from '../../player/channelGuide'
import { useApp, toast } from '../../app/state'
import { closeDialog } from '../../app/nav'
import { SearchField } from '../../ui/SearchField'
import { findGuides, idOf, searchable, searchName, type GuideChannel } from './findGuide'
import { programmeStore } from './store'
import { ShiftSelect, shiftWords } from '../../ui/TimeShift'
import { CloseX } from '../../ui/CloseX'

/** The programme's panel may be underneath: it goes on about what the new guide has at that time */
async function showNewGuide (ch: Channel) {
  const epgKey = await backend.guideOf(versionIds(ch))
  const { ch: still, block } = programmeStore.get()
  if (still !== ch) return
  const now = Date.now()
  const time = block && (block.start > now || block.stop <= now) ? block.start : now
  const p = epgKey ? await programmeAt(epgKey, time) : undefined
  if (programmeStore.get().ch !== ch) return
  programmeStore.set({
    ch: { ...ch, epgKey },
    block: p ? { start: p.start, stop: p.stop, p } : block && { start: block.start, stop: block.stop },
  })
}

/** What a guide channel has on now. (Undefined: not known yet; the line is there, so nothing moves later.) */
function OnNowLine ({ on }: { on: OnNow[string] | undefined }) {
  if (!on) return <span className="gm-now muted">{on === null ? 'Nothing listed for now' : '\u00a0'}</span>
  return (
    <span className="gm-now">
      <span>{on.title}{on.sub ? ' · ' + on.sub : ''}</span>
      <span className="muted">{fmtTime(on.start)} – {fmtTime(on.stop)}</span>
    </span>
  )
}

/** Pick which guide channel a channel uses (or none / automatic). */
export function GuideMatchDialog () {
  const couch = useCouch()
  const ch = useStore(programmeStore, (s) => s.ch)
  const [q, setQ] = useState(() => searchName(ch?.given ?? ch?.name ?? ''))
  const guidesRead = useDataVersion('epg')
  const [list, listing] = useAsync(() => backend.guideChannels(), [guidesRead], [] as GuideChannel[])
  const guides = useApp((s) => s.epgSources.length)
  // What is on everywhere comes a little later than the names, which can be searched meanwhile
  const [playing, looking] = useAsync(() => backend.guideNowAll(), [useNow(5 * 60_000)], {} as Record<string, string>)
  const entries = useMemo(() => searchable(list, playing), [list, playing])
  const shown = useMemo(() => findGuides(entries, q), [entries, q])
  // Asked for, not taken from the channel: whoever opened this may have had it for a while
  const matches = useDataVersion('pins', 'epg')
  const [current] = useAsync(
    () => (ch ? backend.guideOf(versionIds(ch)) : Promise.resolve(undefined)),
    [ch, matches],
    ch?.epgKey
  )
  const minute = useNow(60_000)
  const keys = [...new Set([...(current ? [current] : []), ...shown.map((g) => g.key)])]
  const [onNow] = useAsync(() => backend.guideNow(keys), [keys.join('\n'), matches, minute], {} as OnNow)
  // A guide that is the right one, an hour off (a "+1" channel, another time zone): moved, for this guide channel
  const shifts = useDataVersion('shifts')
  const movable = !!current && !current.startsWith('event|')
  const [shift] = useAsync(
    () => (movable ? backend.guideShift(current).catch(() => 0) : Promise.resolve(0)), [current, movable, shifts], 0
  )
  if (!ch) return null
  const pick = async (epgKey: string | undefined) => {
    try { await backend.setGuide(versionIds(ch), epgKey) } catch (e) { toast(errMsg(e), 'error'); return }
    const on = epgKey && onNow[epgKey]
    toast(
      epgKey === undefined ? 'Guide match set back to automatic'
        : on ? `Guide match saved. On now: ${on.title}`
        : epgKey ? 'Guide match saved'
        : 'This channel will show no guide'
    )
    closeDialog()
    showNewGuide(ch).catch(() => undefined)
  }
  const currentOn = current && onNow[current]
  const move = (minutes: number) => {
    if (!current) return
    backend.setGuideShift(current, minutes)
      .then(() => toast(minutes ? `This guide is shown ${shiftWords(minutes).toLowerCase()}` : 'This guide is on time'))
      .catch((e) => toast(errMsg(e), 'error'))
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Guide for {ch.name}</h2>
        <p className="muted small">
          Currently: {!current ? 'no guide'
            : current.startsWith('event|') ? 'made from the channel’s name'
            : list.find((g) => g.key === current)?.name ?? idOf(current)}
          {currentOn ? `, with ${currentOn.title} on now` : ''}
          . Pick the one that has what this channel is showing: you can search for a channel, or for the programme.
        </p>
        <SearchField value={q} onChange={setQ} placeholder="A channel, or what’s on now" />
        <div className="gm-list">
          {!guides && <p className="muted">No guides added yet (Settings → IPTV Manager → Guides).</p>}
          {shown.map((g) => (
            <button
              key={g.key}
              className={'gm-item' + (g.key === current ? ' on' : '')}
              data-nav
              data-nav-default={couch || undefined}
              onClick={() => pick(g.key)}
            >
              <span className="gm-name">{g.name}</span>
              <OnNowLine on={onNow[g.key]} />
              <span className="muted small">{idOf(g.key)} · {g.source}</span>
            </button>
          ))}
          {guides > 0 && !shown.length && (
            <p className="muted">
              {listing || looking ? 'Looking…'
                : `No guide channel is called “${q}” or has it on now. Try the programme this channel is showing.`}
            </p>
          )}
        </div>
        {movable && (
          <label className="gm-shift">
            <span>
              Times of this guide
              <small className="muted"> Right programmes at the wrong time? Move them, for every channel that has
                this guide.
              </small>
            </span>
            <ShiftSelect value={shift} onChange={move} label="Times of this guide" />
          </label>
        )}
        <div className="row end gm-end">
          <button
            title="Let broadcastr match this channel to a guide by its id and name"
            className="btn ghost"
            onClick={() => pick(undefined)}
          >
            Automatic
          </button>
          <button
            title="Show this channel without programme information"
            className="btn ghost"
            onClick={() => pick('')}
          >
            No guide
          </button>
          <button className="btn ghost" onClick={closeDialog}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

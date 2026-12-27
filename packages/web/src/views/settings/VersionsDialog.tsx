// Settings → IPTV Manager → Channels: the streams of one channel (its versions: HD, FHD …). Which of them plays by
// default, which of those that keep an archive catch-up is played from, and for admins, joining the same channel
// under another name (or from another provider) to it, and taking one out.

import { useEffect, useState } from 'react'
import type { ManagedChannel, ManagedChannels } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { useIsAdmin, toast } from '../../app/state'
import { closeDialog } from '../../app/nav'
import { useCouch } from '../../input/couch'
import { backend } from '../../backend'
import { Logo } from '../../ui/Logo'
import { SearchField } from '../../ui/SearchField'
import { searchName } from '../programme/findGuide'
import { CloseX } from '../../ui/CloseX'

const NOTHING: ManagedChannels = {
  rows: [], counts: { all: 0, hidden: 0, guide: 0, version: 0, joined: 0, look: 0 }, hand: 0,
}
type Version = NonNullable<ManagedChannel['versions']>[number]

/** Where a version is listed, and its quality when its name is told apart by that */
const about = (v: Version) => [
  v.label !== 'Default' && v.label !== v.name ? v.label : '', v.group, v.source,
  v.keeps ? `catch-up, ${v.keeps} day${v.keeps === 1 ? '' : 's'}` : '',
].filter(Boolean).join(' · ')

/** Other channels to join to this one: found by name, as the same channel is usually called something like it */
function Others ({ c }: { c: ManagedChannel }) {
  const [typed, setTyped] = useState(() => searchName(c.given ?? c.name))
  const [q, setQ] = useState(typed)
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 200)
    return () => clearTimeout(t)
  }, [typed])
  const version = useDataVersion('channels', 'sources')
  const [found, looking, failed] = useAsync(
    // (a provider has a channel under dozens of names: enough of them to find the one, those with a guide first)
    () => (q.length < 2 ? Promise.resolve(NOTHING) : backend.manageChannels(q, 'all', 40)),
    [q, version],
    NOTHING
  )
  const others = found.rows.filter((r) => !r.ids.some((id) => c.ids.includes(id)))
  const join = (r: ManagedChannel) => {
    backend.joinChannels([...c.ids, ...r.ids])
      .then(() => toast(`${r.name} and ${c.name} are one channel now`))
      .catch((e) => toast(errMsg(e), 'error'))
  }
  return (
    <>
      <h3 className="vd-head">Merge with another channel</h3>
      <p className="muted small">
        For the same channel under another name, or from another provider, and for a stream that was taken out. Its
        streams join these, for everybody.
      </p>
      <SearchField value={typed} onChange={setTyped} placeholder="Find the channel to merge in" />
      <div className="vd-list">
        {others.map((r) => (
          <button key={r.id} className="gm-item vd-other" data-nav onClick={() => join(r)} title={`Merge ${r.name} in`}>
            <Logo src={r.logo} name={r.name} />
            <span className="vd-text">
              <span className="gm-name">{r.name}</span>
              <span className="muted small">
                {[r.group, r.source, r.versions && `${r.versions.length} streams`].filter(Boolean).join(' · ')}
              </span>
            </span>
          </button>
        ))}
        {failed && <p className="error-text small">That couldn't be looked for. {failed.why}</p>}
        {!others.length && q.length >= 2 && !looking && !failed && (
          <p className="muted small">No other channel is called “{q}”.</p>
        )}
      </div>
    </>
  )
}

export function VersionsDialog ({ id }: { id: string }) {
  const admin = useIsAdmin()
  const couch = useCouch()
  const version = useDataVersion('chanPrefs', 'channels', 'sources')
  // Followed by one of its versions: which of them the row goes by changes with what is chosen here
  const [of, setOf] = useState(id)
  const [c] = useAsync(
    () => backend.managedChannel(of).catch(() => null),
    [of, version],
    undefined as ManagedChannel | null | undefined
  )
  useEffect(() => { if (c === null) closeDialog() }, [c])
  if (!c) return null
  const versions: Version[] = c.versions
    ?? [{ id: c.id, label: 'Default', name: c.name, group: c.group, source: c.source }]
  const change = (what: Promise<unknown>) => { what.catch((e) => toast(errMsg(e), 'error')) }
  const first = (v: string | null) => change(backend.setChannels(c.ids, { first: v }))
  // Where several streams keep an archive: which of them a programme that was shown is played from
  const keeping = versions.filter((v) => v.keeps)
  const catchUp = (v: string | null) => change(backend.setChannels(c.ids, { archive: v }))
  // A channel somebody merged in leaves as it came, with every stream of its name. Of what is one by its names,
  // the one stream leaves, and is a channel of its own from then on
  const merged = c.joined && new Set(versions.map((x) => x.part)).size > 1
  const takeOut = (v: Version) => {
    const going = merged ? versions.filter((x) => x.part === v.part) : [v]
    // (go on with what stays, when what is followed is what goes)
    const stays = versions.find((x) => !going.includes(x))
    if (stays && going.some((x) => x.id === of)) setOf(stays.id)
    change((merged ? backend.takeApart(going.map((x) => x.id)) : backend.takeOut(v.id))
      .then(() => toast(`${v.name} is a channel of its own${merged ? ' again' : ' now'}`)))
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog vd" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Streams of {c.name}</h2>
        <p className="muted small">
          {versions.length > 1
            ? 'The one that plays when this channel is picked, for everybody. The others stay one click away, and step in when it fails.'
              + (keeping.length > 1 ? ' Several keep an archive: catch-up is played from one of them, which can be changed in the player too.'
                : keeping.length === 1 ? ' Catch-up is played from the one that keeps an archive, whichever stream is on.' : '')
            : c.alone ? 'This stream was taken out of its channel, and is one of its own.' : 'This channel has one stream.'}
        </p>
        {admin && c.alone && c.home && (
          <button
            className="btn"
            title="It is one of that channel’s streams again, as it was"
            onClick={() => change(backend.joinChannels([...c.ids, ...c.home!.ids])
              .then(() => toast(`${c.name} is one of ${c.home!.name}’s streams again`)))}
          >
            Put it back with {c.home.name}
          </button>
        )}
        <div className="vd-list">
          {versions.length > 1 && (
            <button
              className={'gm-item' + (c.first ? '' : ' on')}
              data-nav
              data-nav-default={(couch && !c.first) || undefined}
              onClick={() => first(null)}
            >
              <span className="gm-name">Automatic</span>
              <span className="muted small">Whichever the “Default stream” setting picks</span>
            </button>
          )}
          {versions.map((v, i) => (
            <div key={v.id} className="vd-row">
              <button
                className={'gm-item' + (c.first === v.id ? ' on' : '')}
                data-nav
                data-nav-default={(couch && c.first === v.id) || undefined}
                onClick={() => { if (versions.length > 1) first(v.id) }}
                title={versions.length > 1 ? 'Make this the default stream' : undefined}
              >
                <span className="gm-name">
                  {v.name}{i === 0 && versions.length > 1 && <span className="cm-tag">default</span>}
                </span>
                <span className="muted small">{about(v)}</span>
              </button>
              {admin && keeping.length > 1 && v.keeps && (
                <button
                  className={'btn ghost small vd-keeps' + (c.archive === v.id ? ' on' : '')}
                  data-nav
                  aria-pressed={c.archive === v.id}
                  onClick={() => catchUp(c.archive === v.id && c.archiveBy === 'hand' ? null : v.id)}
                  title={c.archive !== v.id
                    ? 'Play catch-up from this stream’s archive, for everybody'
                    : c.archiveBy === 'hand'
                      ? 'Catch-up is played from this stream, as somebody chose. Press to leave it to broadcastr again.'
                      : 'Catch-up is played from this stream: it keeps the longest. Press to keep it that way.'}
                >
                  {c.archive !== v.id ? 'Use for catch-up' : c.archiveBy === 'hand' ? 'Catch-up ✓' : 'Catch-up (auto)'}
                </button>
              )}
              {admin && versions.length > 1 && (
                <button
                  className="btn ghost small"
                  onClick={() => takeOut(v)}
                  title={merged
                    ? 'Not the same channel after all: it is listed by itself again, with its other qualities'
                    : 'Not the same channel after all: this stream is listed by itself from now on'}
                >
                  Take out
                </button>
              )}
            </div>
          ))}
        </div>
        {admin && <Others c={c} />}
        <div className="row end">
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}

// Settings → IPTV Manager: everything about what comes from IPTV providers, in one place and in the order it
// flows. Sources (logins and playlists) and Guides are where it comes from; Groups (making them, their order,
// leaving a provider's out, the order of the channels in one), Channels (ChannelsManager.tsx) and Options are the
// server's lineup made of it. An admin sets it up, for everybody: every profile has the same lineup, and so have
// the apps that get their channels from this server. Only Favourites are a profile's own.

import { useMemo, useState } from 'react'
import type { ItemKind } from '@broadcastr/core/types'
import { isCategoryKey, MY_GROUP } from '@broadcastr/core/prefs'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion, useSticky } from '../../lib/hooks'
import { toast, useApp } from '../../app/state'
import { openDialog } from '../../app/nav'
import { backend } from '../../backend'
import { Icon } from '../../ui/Icon'
import { SearchField } from '../../ui/SearchField'
import { ask } from '../../ui/ask'
import type { GroupEntry } from '../../ui/GroupPanel'
import { Grip, Moves, useArranged, type Line } from '../groups/Arrange'
import { langName, regionName } from '@broadcastr/core/lib/contentFilter'
import { EachChannel } from './ChannelsManager'
import { GuideSettings } from './GuidePanel'
import { SourcesSettings } from './SourcesPanel'
import { Group, Row, Toggle } from './parts'
import { IptvOptions, useServerSettings } from './ServerPanel'

type Tab = 'sources' | 'guides' | 'groups' | 'channels' | 'options'
/** In the order things flow: where they come from, then what is made of them. With what each is for. */
const TABS: [Tab, string, string][] = [
  ['sources', 'Sources', 'Your provider’s logins and playlists: where channels, movies and series come from.'],
  ['guides', 'Guides', 'Where the TV guide’s programmes come from, and which guide goes first.'],
  ['groups', 'Groups', 'Which groups are listed, in what order, and groups of your own. For everybody.'],
  ['channels', 'Channels', 'Every channel: its name and picture, guide, streams, and whether it is listed.'],
  ['options', 'Options', 'How channels are listed, for everybody and for the apps that get them from this server.'],
]
const KINDS: [ItemKind, string][] = [['live', 'Live TV'], ['movie', 'Movies'], ['series', 'Series']]

/** The tab the page opens on next (it keeps the one that was open: useSticky below) */
export const openTab = (tab: Tab) => {
  try { sessionStorage.setItem('bcr.iptv.tab', JSON.stringify(tab)) } catch { /* storage off: it opens on the first */ }
}

/** How channels and titles are listed, everywhere */
function Lineup () {
  const { s, save } = useServerSettings()
  if (!s) return null
  return (
    <Group title="How channels are listed" scope="all">
      <Row
        label="Combine duplicates"
        hint="The HD, FHD and SD streams of a channel, and the same movie or show from several sources, appear once."
      >
        <Toggle
          label="Combine duplicates" checked={s.combineVariants} onChange={(v) => void save({ combineVariants: v })}
        />
      </Row>
      {s.combineVariants && (
        <Row
          label="Default stream"
          hint="Which one plays when somebody presses Play. Your own copy of a movie or show always comes first. The others stay one click away. A channel can have a default of its own, under Channels."
        >
          <select
            value={s.qualityPref}
            onChange={(e) => void save({ qualityPref: e.target.value as 'best' | 'hd' | 'low' })}
            aria-label="Default stream"
          >
            <option value="hd">HD / Full HD (skip 4K)</option>
            <option value="best">Best quality (4K first)</option>
            <option value="low">Lowest (saves data)</option>
          </select>
        </Row>
      )}
      <Row label="Hide channels without a guide" hint="Channels no guide has anything for are left out of the lists.">
        <Toggle
          label="Hide channels without a guide" checked={s.hideNoGuide} onChange={(v) => void save({ hideNoGuide: v })}
        />
      </Row>
      <Row
        label="Short channel names"
        hint="Leaves out the tag a provider puts in front of a name: “US| News One” is listed as “News One”. The group still says where a channel is from, and a name you gave a channel yourself stays."
      >
        <Toggle label="Short channel names" checked={s.tidyNames} onChange={(v) => void save({ tidyNames: v })} />
      </Row>
      <Row
        label="Groups by their tag"
        hint="Groups your provider tagged alike are listed together: “US| News” and “US| Sports” become News and Sports under a heading US, which folds away. In Live TV, Movies and Series. Other apps get the groups under their full names."
      >
        <Toggle label="Groups by their tag" checked={s.groupTags} onChange={(v) => void save({ groupTags: v })} />
      </Row>
    </Group>
  )
}

interface GroupLine extends Line {
  count?: number
  hidden?: boolean
  custom: boolean
  /** What its part is called: said above its first line */
  partName: string
}

/** The groups that can be put in order: the custom ones among themselves, and each provider's */
function groupLines (groups: GroupEntry[]): GroupLine[] {
  const out: GroupLine[] = []
  let part = ''
  let partName = ''
  for (const g of groups) {
    if (g.heading) { part = g.key; partName = g.name; continue }
    const custom = g.key.startsWith(MY_GROUP)
    if (!(custom || isCategoryKey(g.key))) continue
    out.push({ id: g.key, name: g.name, count: g.count, hidden: g.hidden, custom, part, partName })
  }
  return out
}

const change = (what: Promise<unknown>) => { what.catch((e) => toast(errMsg(e), 'error')) }

/** The groups of Live TV, Movies or Series: making one, their order, and which of a provider's are left out */
function Groups () {
  const [kind, setKind] = useSticky<ItemKind>('manager.kind', 'live')
  const version = useDataVersion('groups', 'mygroups', 'channels', 'movies', 'series', 'sources')
  const [groups, loading] = useAsync(
    () => backend.managedGroups(kind).catch(() => [] as GroupEntry[]), [kind, version], [] as GroupEntry[]
  )
  const [ordered] = useAsync(() => backend.ordered().catch(() => [] as string[]), [version], [] as string[])
  const given = useMemo(() => groupLines(groups), [groups])
  const key = `groups:${kind}`
  const { lines, box, span, move, reset, grab, dragged } = useArranged(key, given)
  const left = lines.filter((l) => l.hidden).length
  const sources = useApp((s) => s.sources)
  const [q, setQ] = useState('')
  const find = q.trim().toLowerCase()
  // The lines part by part (the custom groups, then each provider's), each with its place in the whole list
  const parts = useMemo(() => {
    const out: { key: string, name: string, rows: { l: GroupLine, i: number }[] }[] = []
    lines.forEach((l, i) => {
      const last = out[out.length - 1]
      if (last?.key === l.part) last.rows.push({ l, i })
      else out.push({ key: l.part, name: l.partName, rows: [{ l, i }] })
    })
    return out
  }, [lines])
  const back = async () => {
    if (await ask('Put the groups back in your provider’s order?', 'Provider’s order')) reset()
  }
  const showAll = async () => {
    if (await ask('Bring back every group that was left out?', 'Show them')) change(backend.resetChannelPrefs('groups'))
  }
  const setAll = async (rows: GroupLine[], hidden: boolean, of: string) => {
    const ids = rows.filter((l) => !l.custom && !!l.hidden !== hidden).map((l) => l.id)
    if (!ids.length) return
    const n = `${ids.length} group${ids.length === 1 ? '' : 's'}`
    const sure = hidden
      ? await ask(`Leave ${n} of ${of} out of the lists? They can be brought back here.`, 'Leave out')
      : true
    if (sure) change(backend.hideGroups(ids, hidden))
  }
  return (
    <section className="card-section gmg">
      <div className="section-head">
        <h3>Groups</h3>
        <div className="seg" role="tablist" aria-label="Groups of what">
          {KINDS.map(([k, label]) => (
            <button
              key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''}
              onClick={() => setKind(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="cm-top">
        <SearchField value={q} onChange={setQ} placeholder="Find a group" label="Find a group" />
        <button className="btn" onClick={() => openDialog({ kind: 'myGroups', of: kind })}>
          <Icon name="plus" size={16} />New custom group
        </button>
        {ordered.includes(key) && (
          <button className="btn ghost small" onClick={() => void back()}>Provider’s order</button>
        )}
        {left > 0 && (
          <button className="btn ghost small" onClick={() => void showAll()}>Show all again ({left})</button>
        )}
      </div>
      <div className="gmg-list" ref={box}>
        {parts.map((part) => {
          const rows = find ? part.rows.filter(({ l }) => l.name.toLowerCase().includes(find)) : part.rows
          if (!rows.length) return null
          const custom = rows[0].l.custom
          const listed = part.rows.filter(({ l }) => !l.hidden).length
          const source = sources.find((s) => 'h:' + s.id === part.key)
          const these = rows.map(({ l }) => l)
          return (
            <div key={part.key} className="gmg-part">
              <div className="gmg-part-head">
                <h3 className="vd-head">{part.name}</h3>
                <span className="muted small">
                  {custom || listed === part.rows.length
                    ? `${part.rows.length.toLocaleString()} group${part.rows.length === 1 ? '' : 's'}`
                    : `${listed.toLocaleString()} of ${part.rows.length.toLocaleString()} listed`}
                </span>
                <span className="grow" />
                {!custom && these.some((l) => l.hidden) && (
                  <button className="btn ghost small" data-nav onClick={() => void setAll(these, false, part.name)}>
                    {find ? `Show these (${these.filter((l) => l.hidden).length})` : 'Show all'}
                  </button>
                )}
                {!custom && these.some((l) => !l.hidden) && (find || part.rows.length > 1) && (
                  <button className="btn ghost small" data-nav onClick={() => void setAll(these, true, part.name)}>
                    {find ? `Leave these out (${these.filter((l) => !l.hidden).length})` : 'Leave all out'}
                  </button>
                )}
              </div>
              {source && (source.type === 'xtream' || source.type === 'm3u') && !find && (
                <div className="gmg-import small">
                  <span className="muted">
                    {source.filter?.enabled
                      ? `Only fetched from the provider: ${source.filter.langs.map(langName).join(', ') || 'any language'}`
                        + (source.filter.regions.length ? ` · ${source.filter.regions.map(regionName).join(', ')}` : '')
                        + (source.skipped ? ` · ${source.skipped.toLocaleString()} items skipped` : '')
                      : 'Everything your provider has is fetched. A filter by language and region makes a big list load faster.'}
                  </span>
                  <button
                    className="btn ghost small" data-nav
                    title="Which languages, regions and groups are fetched from this provider at all"
                    onClick={() => openDialog({ kind: 'filter', id: source.id })}
                  >
                    Import filter…
                  </button>
                </div>
              )}
              {rows.map(({ l, i }) => {
                const { from, to } = span(i)
                return (
                  <div
                    key={l.id}
                    className={'arr-row' + (l.hidden ? ' off' : '') + (l.id === dragged ? ' dragged' : '')}
                    data-line={l.id}
                  >
                    {/* (found by name, a line has no place to be moved to among the few that show) */}
                    {!find && <Grip id={l.id} grab={grab} />}
                    <span className="arr-place">{i - from + 1}</span>
                    <span className="arr-name">
                      {l.name}
                      {l.count !== undefined && <small className="muted"> {l.count.toLocaleString()}</small>}
                    </span>
                    {l.custom && (
                      <button
                        className="btn ghost small" data-nav
                        title={`Rename ${l.name}, change what is in it, or remove it`}
                        onClick={() => openDialog({ kind: 'myGroups', of: kind, edit: l.id.slice(MY_GROUP.length) })}
                      >
                        Edit
                      </button>
                    )}
                    {kind === 'live' && (
                      <button
                        className="btn ghost small" data-nav title={`The order of the channels in ${l.name}`}
                        onClick={() => openDialog({ kind: 'arrange', list: l.id, name: l.name })}
                      >
                        Channels
                      </button>
                    )}
                    {!find && <Moves name={l.name} i={i} from={from} to={to} move={move} />}
                    {l.custom
                      ? <span className="gmg-nohide" />
                      : (
                        <Toggle
                          label={`List ${l.name}`}
                          checked={!l.hidden}
                          onChange={(shown) => change(backend.hideGroup(l.id, !shown))}
                        />
                      )}
                  </div>
                )
              })}
            </div>
          )
        })}
        {!lines.length && <p className="muted pad">{loading ? 'Loading…' : 'No groups yet.'}</p>}
        {!!lines.length && !!find && !lines.some((l) => l.name.toLowerCase().includes(find)) && (
          <p className="muted pad">No group is called that.</p>
        )}
      </div>
    </section>
  )
}

export function IptvManager () {
  const [kept, setTab] = useSticky<Tab>('iptv.tab', 'sources')
  const tab = TABS.some(([t]) => t === kept) ? kept : 'sources'
  return (
    <>
      <div className="gmg-tabs">
        {/* (on a phone they are a line to scroll along: the one that is open is in sight) */}
        <div className="seg" role="tablist" aria-label="IPTV Manager" ref={(box) => {
          const on = box?.querySelector<HTMLElement>('.on')
          if (box && on) box.scrollLeft = Math.max(0, on.offsetLeft - box.offsetLeft - 40)
        }}>
          {TABS.map(([t, label]) => (
            <button
              key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''}
              onClick={() => setTab(t)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="muted small">{TABS.find(([t]) => t === tab)?.[2]}</span>
      </div>
      {tab === 'sources' && <><SourcesSettings /><IptvOptions /></>}
      {tab === 'guides' && <GuideSettings />}
      {tab === 'groups' && <Groups />}
      {tab === 'channels' && <EachChannel />}
      {tab === 'options' && <Lineup />}
    </>
  )
}

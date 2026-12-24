// Settings → Guide Manager: the server's lineup, in one place. How channels are listed, the groups (making them,
// their order, leaving a provider's out, the order of the channels in one), and every channel (ChannelsManager.tsx).
// An admin sets it up, for everybody: every profile has the same lineup, and so have the apps that get their
// channels from this server. Only Favourites are a profile's own.

import { useMemo } from 'react'
import type { ItemKind } from '@broadcastr/core/types'
import { isCategoryKey, MY_GROUP } from '@broadcastr/core/prefs'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion, useSticky } from '../../lib/hooks'
import { toast } from '../../app/state'
import { openDialog } from '../../app/nav'
import { backend } from '../../backend'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import type { GroupEntry } from '../../ui/GroupPanel'
import { Grip, Moves, useArranged, type Line } from '../groups/Arrange'
import { EachChannel } from './ChannelsManager'
import { Group, Row, Toggle } from './parts'
import { useServerSettings } from './ServerPanel'

type Tab = 'lineup' | 'groups' | 'channels'
const TABS: [Tab, string][] = [['lineup', 'Lineup'], ['groups', 'Groups'], ['channels', 'Channels']]
const KINDS: [ItemKind, string][] = [['live', 'Live TV'], ['movie', 'Movies'], ['series', 'Series']]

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
  const back = async () => {
    if (await ask('Put the groups back in your provider’s order?', 'Provider’s order')) reset()
  }
  const showAll = async () => {
    if (await ask('Bring back every group that was left out?', 'Show them')) change(backend.resetChannelPrefs('groups'))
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
      <p className="muted small cm-about">
        The order they are listed in, and which of your provider’s are left out: a group that is off isn’t listed,
        and what is only in it isn’t under All or in a search. Custom groups are put together by hand, of anything
        from any provider.
      </p>
      <div className="cm-top">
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
        {lines.map((l, i) => {
          const { from, to } = span(i)
          return (
            <div key={l.id} className="arr-part">
              {i === from && <h3 className="vd-head">{l.partName}</h3>}
              <div
                className={'arr-row' + (l.hidden ? ' off' : '') + (l.id === dragged ? ' dragged' : '')}
                data-line={l.id}
              >
                <Grip id={l.id} grab={grab} />
                <span className="arr-place">{i - from + 1}</span>
                <span className="arr-name">
                  {l.name}
                  {l.count !== undefined && <small className="muted"> {l.count.toLocaleString()}</small>}
                </span>
                {l.custom && (
                  <button
                    className="btn ghost small" data-nav title={`Rename ${l.name}, change what is in it, or remove it`}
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
                <Moves name={l.name} i={i} from={from} to={to} move={move} />
                {l.custom
                  ? <span className="gmg-nohide" />
                  : (
                    <Toggle
                      label={l.hidden ? `Show ${l.name}` : `Leave ${l.name} out`}
                      checked={!l.hidden}
                      onChange={(shown) => change(backend.hideGroup(l.id, !shown))}
                    />
                  )}
              </div>
            </div>
          )
        })}
        {!lines.length && <p className="muted pad">{loading ? 'Loading…' : 'No groups yet.'}</p>}
      </div>
    </section>
  )
}

export function GuideManager () {
  const [tab, setTab] = useSticky<Tab>('manager.tab', 'lineup')
  return (
    <>
      <div className="gmg-tabs">
        <div className="seg" role="tablist" aria-label="Guide Manager">
          {TABS.map(([t, label]) => (
            <button
              key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''}
              onClick={() => setTab(t)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="muted small">
          One lineup for everybody, and for the apps that get their channels from this server. Favourites stay
          each profile’s own.
        </span>
      </div>
      {tab === 'lineup' && <Lineup />}
      {tab === 'groups' && <Groups />}
      {tab === 'channels' && <EachChannel />}
    </>
  )
}

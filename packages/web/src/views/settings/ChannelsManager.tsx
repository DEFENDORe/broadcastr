// The IPTV Manager's channels: every channel in one list, to see and change what was chosen for it: its name and
// picture, whether it is hidden, which guide it has, which of its streams (HD, FHD …) plays by default, and which
// channels it is made of, by their names or by hand. Searching finds any channel, so the same list is where such
// a choice is made for one that hasn't got one yet. All of it is the server's: for everybody, and for other apps.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Channel, ManagedChannel, ManagedChannels, ManagedFilter } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { useIsAdmin, useSettings, toast } from '../../app/state'
import { openDialog } from '../../app/nav'
import { backend } from '../../backend'
import { Logo } from '../../ui/Logo'
import { Icon } from '../../ui/Icon'
import { shiftWords } from '../../ui/TimeShift'
import { SearchField } from '../../ui/SearchField'
import { ask } from '../../ui/ask'
import { Failed } from '../../ui/Failed'
import { programmeStore } from '../programme/store'
import { Pick, Toggle } from './parts'

/** So many at a time, and so many at most: a list of thousands is searched, not scrolled */
const STEP = 60
const MOST = 480
const NONE: ManagedChannels = {
  rows: [], counts: { all: 0, hidden: 0, guide: 0, version: 0, joined: 0, look: 0 }, hand: 0,
}
const KINDS: [ManagedFilter, string][] = [
  ['all', 'All'],
  ['hidden', 'Hidden'],
  ['guide', 'Custom guide'],
  ['version', 'Custom default'],
  ['joined', 'Several streams'],
  ['look', 'Custom name'],
]
/** Putting everything of one kind back: what is asked, the button that does it, and what it is called */
const RESET: Partial<Record<ManagedFilter, { ask: string, yes: string, button: string, admin?: boolean }>> = {
  hidden: { ask: 'Show every hidden channel again?', yes: 'Show them', button: 'Show all again' },
  guide: {
    ask: 'Let broadcastr match every channel to a guide by itself again, with every guide on time?',
    yes: 'Back to automatic',
    button: 'All back to automatic',
    admin: true,
  },
  version: {
    ask: 'Let the “Default stream” setting pick which stream plays, for every channel?',
    yes: 'Back to automatic',
    button: 'All back to automatic',
    admin: true,
  },
  look: {
    ask: 'Give every channel the name and the picture your provider has for it again?',
    yes: 'Provider’s own',
    button: 'All back to the provider’s',
    admin: true,
  },
  joined: {
    ask: 'Undo every custom merge and every split? Channels are one by their names again, as at the start.',
    yes: 'Undo them',
    button: 'Undo custom merges and splits',
    admin: true,
  },
}
const EMPTY: Record<ManagedFilter, string> = {
  all: 'No channels yet.',
  hidden: 'No hidden channels. Search for one under All and turn it off, or use Hide channel in the guide.',
  guide: 'No channel has a custom guide: each has the one broadcastr matched it to. Search for one under All to give it another.',
  version: 'No channel has a custom default stream. Search for one under All to choose which of its streams plays.',
  joined: 'No channel has more than one stream. Search for one under All and open its streams to merge another into it.',
  look: 'Every channel has the name and the picture your provider gave it. Search for one under All and pick its name to change them.',
}

async function chooseGuide (c: ManagedChannel) {
  const versions = (await Promise.all(c.ids.map((id) => backend.channel(id)))).filter((x): x is Channel => !!x)
  if (!versions.length) { toast('That channel is no longer there.', 'error'); return }
  programmeStore.set({
    ch: { ...versions[0], epgKey: c.guide?.key, variants: versions }, block: null, lineup: [], favIds: null,
  })
  openDialog({ kind: 'guideMatch' })
}

const change = (what: Promise<unknown>) => { what.catch((e) => toast(errMsg(e), 'error')) }

/** A channel's name: for an admin, the way to give it another, and a picture */
function Who ({ admin, title, onClick, children }: {
  admin: boolean, title: string, onClick: () => void, children: ReactNode
}) {
  return admin
    ? <button className="cm-name cm-who" title={title} onClick={onClick}>{children}</button>
    : <div className="cm-name">{children}</div>
}

function ChannelRow ({ c, admin, combined }: { c: ManagedChannel, admin: boolean, combined: boolean }) {
  // Told apart by what differs ("FHD", "HD"), or by their names when that says nothing
  const plain = new Set(c.versions?.map((v) => v.label)).size === c.versions?.length
  const guide = c.guide ? c.guide.name + (c.guide.source ? ` (${c.guide.source})` : '') : 'None'
  return (
    <div className={'cm-row' + (c.hidden ? ' off' : '')}>
      <Logo src={c.logo} name={c.name} />
      <Who
        admin={admin}
        title={`Give ${c.name} another name or picture`}
        onClick={() => openDialog({ kind: 'channelLook', id: c.id })}
      >
        <b>{c.name}{admin && <Icon name="edit" size={13} />}</b>
        <small>
          {c.group}{c.source ? ' · ' + c.source : ''}
          {c.named && <span className="cm-tag" title={`Your provider calls it ${c.given}`}>custom name</span>}
          {c.joined && <span className="cm-tag" title="Somebody merged channels to make this one">custom merge</span>}
          {c.alone && <span className="cm-tag" title="Somebody took this stream out of its channel">split off</span>}
        </small>
      </Who>
      <div className="cm-cell">
        <small>
          Guide
          {c.guideBy !== 'auto' && <span className="cm-tag" title="Chosen here, not matched by broadcastr">custom</span>}
          {!!c.shift && <span className="cm-tag" title="Its guide’s times were moved">{shiftWords(c.shift)}</span>}
        </small>
        {admin
          ? (
            <Pick
              none={!c.guide}
              onClick={() => void chooseGuide(c)}
              title="Pick the guide channel that has what this channel shows, none, or leave it to broadcastr again"
            >
              {guide}
            </Pick>
          )
          : <span className={'cm-said' + (c.guide ? '' : ' muted')}>{guide}</span>}
      </div>
      {combined && (c.versions || admin) && (
        <div className="cm-cell">
          <small>
            Default stream
            {c.first && <span className="cm-tag" title="Chosen for this channel, not by the setting above">custom</span>}
          </small>
          <Pick
            none={!c.versions}
            onClick={() => openDialog({ kind: 'versions', id: c.id })}
            title={admin
              ? 'Which stream plays by default, taking one out, and merging the same channel under another name in'
              : 'Which stream plays when you pick this channel'}
          >
            {c.versions
              ? `${plain ? c.versions[0].label : c.versions[0].name} · ${c.versions.length} streams`
              : 'Only one stream'}
          </Pick>
        </div>
      )}
      <Toggle
        label={`List ${c.name}`}
        checked={!c.hidden}
        onChange={(shown) => change(backend.setChannels(c.ids, { hidden: !shown }))}
      />
    </div>
  )
}

export function EachChannel () {
  const admin = useIsAdmin()
  const combined = useSettings((s) => s.combineVariants)
  const version = useDataVersion('chanPrefs', 'pins', 'channels', 'epg', 'sources')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [chosen, setShow] = useState<ManagedFilter>('all')
  const [limit, setLimit] = useState(STEP)
  // (a channel has several streams only while duplicates are combined)
  const kinds = KINDS.filter(([kind]) => combined || (kind !== 'version' && kind !== 'joined'))
  const show = kinds.some(([kind]) => kind === chosen) ? chosen : 'all'
  // (asked for once the typing stops)
  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setLimit(STEP) }, 200)
    return () => clearTimeout(t)
  }, [typed])
  const [list, loading, failed] = useAsync(
    () => backend.manageChannels(q, show, limit), [q, show, limit, version], NONE
  )
  const { rows, counts } = list
  const all = RESET[show]
  // (most are merged by their names: there is something to undo only where somebody did something)
  const some = show === 'joined' ? list.hand : counts[show]
  // The list scrolls in a box of its own, so the page stays short however many channels there are. It goes on by
  // itself when its end comes into view, and starts at the top with another search or another kind
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current?.scrollTo({ top: 0 }) }, [q, show])
  const left = counts[show] - rows.length
  const more = left > 0 && limit < MOST
  const onScroll = () => {
    const el = box.current
    if (el && more && !loading && el.scrollTop + el.clientHeight > el.scrollHeight - 240) setLimit((n) => n + STEP)
  }
  const reset = async () => {
    if (all && show !== 'all' && await ask(all.ask, all.yes)) change(backend.resetChannelPrefs(show))
  }
  return (
    <section className="card-section cm">
      <div className="section-head"><h3>Each channel</h3></div>
      <p className="muted small cm-about">
        Find a channel to hide it or bring it back, or give it another name, picture or guide
        {combined ? ', choose which of its streams plays by default, take one out, or merge the same channel under another name in' : ''}.
        All of it is for everybody, and for the apps that get their channels from this server.
      </p>
      <div className="cm-top">
        <SearchField value={typed} onChange={setTyped} placeholder="Search channels" label="Search channels" />
        <div className="seg cm-kinds" role="tablist" aria-label="Which channels">
          {kinds.map(([kind, label]) => (
            <button
              key={kind}
              role="tab"
              aria-selected={show === kind}
              className={show === kind ? 'on' : ''}
              onClick={() => { setShow(kind); setLimit(STEP) }}
            >
              {label}<span className="cm-count">{counts[kind].toLocaleString()}</span>
            </button>
          ))}
        </div>
        {all && !q && some > 0 && (admin || !all.admin) && (
          <button className="btn ghost small" onClick={() => void reset()}>{all.button}</button>
        )}
      </div>
      <div className="cm-scroll" ref={box} onScroll={onScroll}>
        {failed && !rows.length && <Failed failed={failed} what="The channels" />}
        <div className="cm-list">
          {rows.map((c) => <ChannelRow key={c.id} c={c} admin={admin} combined={combined} />)}
        </div>
        {!rows.length && !loading && !failed && (
          <p className="muted pad">
            {q ? `No channel is called “${q}”${show === 'all' ? '.' : ' here. Look under All.'}` : EMPTY[show]}
          </p>
        )}
        {more && (
          <button className="btn ghost cm-more" onClick={() => setLimit((n) => n + STEP)}>
            Show more ({left.toLocaleString()} left)
          </button>
        )}
        {left > 0 && !more && (
          <p className="muted small cm-rest">
            These are the first {rows.length.toLocaleString()}. Search for a channel to find it among the
            other {left.toLocaleString()}.
          </p>
        )}
      </div>
    </section>
  )
}

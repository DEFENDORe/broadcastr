// The channels, over the picture: what is on elsewhere, without leaving what is being watched. It opens on the channel
// that plays, in the group the guide was on; left and right go to the next group.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Channel } from '@broadcastr/core/types'
import { fmtTime } from '@broadcastr/core/lib/util'
import { backend } from '../backend'
import { channelsFor, groupsFor } from '../data/queries'
import { epg, findAt } from '../guide/epg'
import { bump } from '../input/highlight'
import { useCouch } from '../input/couch'
import { useAsync, useDataVersion, useEpgVersion, useNow } from '../lib/hooks'
import { PadKey } from '../ui/ButtonHints'
import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { PlayingMark } from '../ui/PlayingMark'
import { LOCKED_TIP } from '../ui/tips'
import { player } from './controller'
import { playerStore, usePlayer } from './state'
import { sameChannel } from './trail'
import { groupOfList, listIs } from './listGroup'
import { channelOrder } from '../data/channelOrder'

/** In the order the guide has them */

/** The group it was started from; else the one the guide is on, if this channel is in it; else the channel's own */
async function groupOf (on: Channel | null): Promise<string> {
  const key = localStorage.getItem('broadcastr.liveGroup')
  if (!on) return key ?? 'all'
  const { lineup } = playerStore.get()
  const from = groupOfList(lineup)
  if (from && lineup.some((c) => sameChannel(c, on))) return from
  if (key && (await channelsFor(key, channelOrder()).catch(() => [])).some((c) => sameChannel(c, on))) return key
  return backend.channelGroupKey(on)
}

export function ChannelsPanel ({ close }: { close: () => void }) {
  const on = usePlayer((s) => s.item?.kind === 'live' || s.item?.kind === 'catchup' ? s.item.channel : null)
  const couch = useCouch()
  const version = useDataVersion('groups', 'channels', 'favorites')
  const [listed] = useAsync(() => groupsFor('live'), [version], [])
  // (without the names of the sources they are under, or "Edit groups…": those are no groups to step to)
  const groups = useMemo(() => listed.filter((g) => !g.heading && !g.action), [listed])
  const [key, setKey] = useState<string | null>(null)
  // (which group it opens on is settled once: picking a channel closes it)
  useEffect(() => {
    void groupOf(on).then((k) => setKey((was) => was ?? k))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [loaded] = useAsync(
    async () => ({ key, list: key ? await channelsFor(key, channelOrder()) : [] as Channel[] }),
    [key, version],
    { key: null as string | null, list: [] as Channel[] }
  )
  const { list } = loaded
  // (what plays from this list remembers the group it is: "Now playing" comes back to it)
  useEffect(() => { if (loaded.key) listIs(list, loaded.key) }, [list, loaded.key])

  const box = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useVirtualizer({
    count: list.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => couch ? 76 : 64,
    overscan: 8,
  })
  useEpgVersion()
  const now = useNow(5000)

  // A group's list is there: the highlight goes to the channel that plays, else to the first
  useEffect(() => {
    if (!loaded.key) return
    const at = Math.max(0, on ? list.findIndex((c) => sameChannel(c, on)) : 0)
    rows.scrollToIndex(at, { align: 'center' })
    let frames = 0
    let next = 0
    const focus = () => {
      const row = box.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)
      if (row) row.focus({ preventScroll: true })
      else if (frames++ < 5) next = requestAnimationFrame(focus)
      else box.current?.focus({ preventScroll: true })
    }
    next = requestAnimationFrame(focus)
    return () => cancelAnimationFrame(next)
  }, [loaded.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const step = (by: 1 | -1) => {
    const i = groups.findIndex((g) => g.key === key)
    const to = groups[i + by]
    if (to) setKey(to.key)
    else bump(by > 0 ? 'right' : 'left')
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLSelectElement) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      if (!e.repeat) step(e.key === 'ArrowRight' ? 1 : -1)
    } else if (e.key === 'ChannelUp' || e.key === 'ChannelDown') {
      // (a remote's channel buttons page through a list, here as elsewhere)
      e.preventDefault()
      e.stopPropagation()
      const page = e.key === 'ChannelUp' ? 'PageUp' : 'PageDown'
      e.target.dispatchEvent(new KeyboardEvent('keydown', { key: page, bubbles: true, cancelable: true }))
    }
  }
  const pick = (channel: Channel) => {
    close()
    // (from a programme of the past, its own channel is a choice too: what is on there now)
    const { item } = playerStore.get()
    if (item?.kind === 'live' && sameChannel(item.channel, channel)) return
    void player.play({ kind: 'live', channel }, { lineup: list, here: true })
  }

  return (
    <div
      ref={box}
      className="chp"
      tabIndex={-1}
      role="dialog"
      aria-label="Channels"
      data-nav-scope
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="chp-head">
        <button
          className="pbtn small"
          tabIndex={-1}
          onClick={() => step(-1)}
          aria-label="Previous group"
          title="The group before this one (←)"
        >
          <Icon name="left" size={20} />
        </button>
        {couch ? <b className="chp-group">{groups.find((g) => g.key === key)?.name}</b> : (
          <select value={key ?? ''} onChange={(e) => setKey(e.target.value)} aria-label="Group" title="Choose a group">
            {groups.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}
          </select>
        )}
        <button
          className="pbtn small"
          tabIndex={-1}
          onClick={() => step(1)}
          aria-label="Next group"
          title="The group after this one (→)"
        >
          <Icon name="right" size={20} />
        </button>
        {!couch && (
          <button className="pbtn small" tabIndex={-1} onClick={close} aria-label="Close" title="Close the list (Esc)">
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      <div className="chp-list" ref={scroller} data-nav-group="over-picture">
        <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
          {rows.getVirtualItems().map((v) => {
            const ch = list[v.index]
            const p = ch.epgKey ? findAt(epg.get(ch.epgKey), now) : undefined
            const playing = !!on && sameChannel(ch, on)
            return (
              <button
                key={ch.id}
                className={'chp-row' + (playing ? ' playing' : '')}
                data-nav
                data-nav-id={ch.id}
                data-index={v.index}
                style={{ transform: `translateY(${v.start}px)`, height: v.size }}
                onClick={() => pick(ch)}
              >
                <Logo src={ch.logo} name={ch.name} />
                <span className="chp-text">
                  <span className="chp-name">
                    {playing && <PlayingMark />}
                    {ch.num !== undefined && <span className="chp-num">{ch.num}</span>}
                    {ch.locked && (
                      <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>
                    )}
                    {ch.name}
                  </span>
                  <span className="chp-now">{p ? p.title : 'No programme information'}</span>
                  {p && (
                    <span className="bar">
                      <span style={{ width: `${((now - p.start) / (p.stop - p.start)) * 100}%` }} />
                    </span>
                  )}
                </span>
                {p && <span className="chp-until">until {fmtTime(p.stop)}</span>}
              </button>
            )
          })}
        </div>
        {loaded.key && !list.length && <p className="chp-none">No channels in this group.</p>}
      </div>
      {couch && (
        <div className="pad-hints in-player" aria-hidden="true">
          <span className="pad-hint"><PadKey button="A" />Watch</span>
          <span className="pad-hint"><kbd className="pad-btn">◂ ▸</kbd>Group</span>
          <span className="pad-hint"><PadKey button="B" />Close</span>
        </div>
      )}
    </div>
  )
}

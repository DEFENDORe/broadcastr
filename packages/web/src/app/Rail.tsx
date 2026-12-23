// The side menu.

import { useOtherDevices, openRemote } from '../ui/Remote'
import { drivenOf, useRemotes } from './remotes'
import { Icon } from '../ui/Icon'
import { useRemote } from '../input/mode'
import { player } from '../player/controller'
import { isTv, usePlayer } from '../player/state'
import { isCouch, useCouch } from '../input/couch'
import { enterPage } from '../input/spatial'
import { useApp, type View } from './state'
import { nowPlayingNext, nowPlayingOrFull } from './nowPlaying'
import { useStore } from '../lib/store'
import { navigate } from './nav'
import { opensOnGroups, type NavItem } from './sections'

/** The side rail's note while sources or guides are being imported: what it's doing and how far along */
export function RailImport () {
  const importing = useApp((s) => Object.values(s.imports))
  if (!importing.length) return null
  const first = importing[0]
  return (
    <div className="rail-import" title={importing.map((i) => i.phase).join(', ')}>
      <div className="spinner small" />
      <span>{first.phase}{first.percent !== undefined ? ` ${Math.round(first.percent)}%` : ''}</span>
    </div>
  )
}

/** The side rail: playing on another device, when there is one. (Not in the TV layout: a TV is what is played on.) */
export function RailCast () {
  const driven = useRemotes(drivenOf)
  if (!useOtherDevices()) return null
  return (
    <button
      className={'rail-item rail-cast' + (driven ? ' on' : '')}
      onClick={openRemote}
      title={driven
        ? `You are controlling ${driven.name}. Open its remote.`
        : 'Play on another of your devices, control it from here, or show its picture here too'}
    >
      <Icon name="remote" size={22} />
      <span>Remote</span>
    </button>
  )
}

/**
 * The side menu's "Now playing": goes to its programme in the guide, or its page. A remote has no View
 * button, so with one the menu opens on this (Back from any page), and holding OK (X) closes the video. A
 * film goes straight to full screen then: its page has nothing more to say about it. A programme in the
 * guide is one more OK away from that. With a mouse, a second click there is full screen for anything, and the
 * button says so beforehand with the full screen's picture. (In the TV layout the highlight has gone to the
 * page by then, where one more press is full screen anyway.)
 */
export function RailNowPlaying ({ title }: { title: string }) {
  const remote = useRemote()
  const full = usePlayer((s) => !isTv(s.item)) && remote
  const couch = useCouch()
  const next = useStore(nowPlayingNext, (s) => s.full) && !couch
  const open = () => {
    if (full) player.setMode('full')
    else nowPlayingOrFull()
  }
  const close = (e: React.KeyboardEvent) => {
    if (e.key !== 'i' && e.key !== 'I' && e.key !== 'ContextMenu') return
    e.preventDefault()
    e.stopPropagation()
    player.stop()
  }
  return (
    <button className="rail-item rail-np" onClick={open} onKeyDown={close}
      data-nav-chosen={remote ? '' : undefined}
      title={full || next
        ? `Now playing: ${title}. Full screen.`
        : `Now playing: ${title}. Go to it; twice for full screen.`}>
      <Icon name={next ? 'fullscreen' : 'play'} size={22} />
      <span>Now playing</span>
      <span className="rail-dot np" />
    </button>
  )
}

export function RailItem ({ item: n, view, recording, busy }: {
  item: NavItem
  view: View
  recording: boolean
  busy?: boolean
}) {
  return (
    <button
      className={'rail-item' + (view === n.view ? ' active' : '')}
      onClick={() => { navigate(n.view); if (isCouch()) enterPage(opensOnGroups(n.view) ? 'groups' : undefined) }}
      aria-current={view === n.view ? 'page' : undefined}
      title={n.tip}
    >
      <Icon name={n.icon} size={22} />
      <span>{n.label}</span>
      {busy && (
        <span className="rail-dot busy" title="Channels or a TV guide are being loaded. See Settings → IPTV sources." />
      )}
      {n.view === 'recordings' && recording && (
        <span className="rail-dot rec" title="Something is being recorded right now" />
      )}
    </button>
  )
}

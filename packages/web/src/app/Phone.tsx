// The bars along the top and bottom of a phone.

import { Icon } from '../ui/Icon'
import { RemoteButton } from '../ui/Remote'
import { navigate, useNav, goBack } from './nav'
import { nowPlayingOrFull } from './nowPlaying'
import type { View } from './state'
import type { NavItem } from './sections'

// Phones: a few roomy tabs along the bottom, with Recordings, Search and Settings always in the bar at
// the top. Sports is the other half of Live TV there (a Guide / Sports switch in the top bar).
const PHONE_TABS: NavItem[] = [
  { view: 'home', label: 'Home', icon: 'home' },
  { view: 'live', label: 'Live TV', icon: 'live' },
  { view: 'movies', label: 'Movies', icon: 'movie' },
  { view: 'series', label: 'Series', icon: 'series' },
  { view: 'activity', label: 'Activity', icon: 'chart' },
]
const PHONE_TITLES: Partial<Record<View, string>> = {
  home: 'Home',
  live: 'Live TV',
  sports: 'Sports',
  movies: 'Movies',
  series: 'Series',
  recordings: 'Recordings',
  activity: 'Activity',
  search: 'Search',
  settings: 'Settings',
}

/** Phones: the tabs along the bottom */
export function PhoneTabs ({ view, homeOn }: { view: View, homeOn: boolean }) {
  const active = (n: NavItem) => n.view === view || (n.view === 'live' && view === 'sports')
  return (
    <nav className="rail phone-tabs" aria-label="Main">
      <div className="rail-main">
        {PHONE_TABS.filter((n) => n.view !== 'home' || homeOn).map((n) => (
          <button
            key={n.view}
            className={'rail-item' + (active(n) ? ' active' : '')}
            onClick={() => navigate(n.view)}
            aria-current={active(n) ? 'page' : undefined}
          >
            <Icon name={n.icon} size={22} />
            <span>{n.label}</span>
          </button>
        ))}
      </div>
    </nav>
  )
}

/**
 * Phones: the bar at the top. Where you are (on Live TV, a Guide / Sports switch), then what
 * belongs to the whole app: Now playing (while something plays; else the remote, if there is
 * another device; the player has a button for it too), Recordings, Search and Settings.
 */
export function PhoneTop ({ view, sportsOn, busy, recording, playing }: {
  view: View
  sportsOn: boolean
  busy: boolean
  recording: boolean
  /** title of what is playing */
  playing?: string
}) {
  const liveSide = (view === 'live' || view === 'sports') && sportsOn
  // A movie or show page: Back lives here instead of taking a row of its own on the page
  const inDetail = useNav((s) =>
    (!!s.detail && (view === 'movies' || view === 'series')) || (!!s.section && view === 'settings'))
  return (
    <header className={'phone-top' + (inDetail ? ' in-detail' : '') + (playing !== undefined ? ' has-np' : '')}>
      {inDetail
        ? (
          <>
            <button className="btn ghost pt-back" onClick={goBack}><Icon name="left" size={16} />Back</button>
            <h1 className="pt-title">{PHONE_TITLES[view]}</h1>
          </>
        )
        : liveSide
        ? (
          <div className="seg pt-seg" role="tablist" aria-label="Live TV">
            <button
              role="tab"
              aria-selected={view === 'live'}
              className={view === 'live' ? 'on' : ''}
              onClick={() => navigate('live')}
            >
              <Icon name="guide" size={15} />
              Guide
            </button>
            <button
              role="tab"
              aria-selected={view === 'sports'}
              className={view === 'sports' ? 'on' : ''}
              onClick={() => navigate('sports')}
            >
              <Icon name="trophy" size={15} />
              Sports
            </button>
          </div>
          )
        : <h1 className="pt-title">{PHONE_TITLES[view] ?? 'broadcastr'}</h1>}
      <span className="grow" />
      {playing === undefined && <RemoteButton className="pt-btn" />}
      {playing !== undefined && (
        <button
          className="pt-btn pt-np"
          onClick={nowPlayingOrFull}
          aria-label={'Now playing: ' + playing}
          title={'Now playing: ' + playing + '. Go to it; again for full screen.'}
        >
          <Icon name="play" size={21} />
          <span className="rail-dot np" />
        </button>
      )}
      <button
        title="Recordings and reminders"
        className={'pt-btn' + (view === 'recordings' ? ' on' : '')}
        onClick={() => navigate('recordings')}
        aria-label="Recordings and reminders"
        aria-current={view === 'recordings' ? 'page' : undefined}
      >
        <Icon name="recordings" size={21} />
        {recording && <span className="rail-dot rec" title="Something is being recorded right now" />}
      </button>
      <button
        title="Search"
        className={'pt-btn' + (view === 'search' ? ' on' : '')}
        onClick={() => navigate('search')}
        aria-label="Search"
        aria-current={view === 'search' ? 'page' : undefined}
      >
        <Icon name="search" size={21} />
      </button>
      <button
        title="Settings"
        className={'pt-btn' + (view === 'settings' ? ' on' : '')}
        onClick={() => navigate('settings')}
        aria-label="Settings"
        aria-current={view === 'settings' ? 'page' : undefined}
      >
        <Icon name="settings" size={21} />
        {busy && (
          <span
            className="rail-dot busy"
            title="Channels or a TV guide are being loaded. See Settings → IPTV sources."
          />
        )}
      </button>
    </header>
  )
}

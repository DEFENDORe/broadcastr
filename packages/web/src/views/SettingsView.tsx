// Settings: the list of sections, and the one that is open. Each section is a file in settings/.

import { useEffect, useRef } from 'react'
import { useApp, useIsAdmin, appStore } from '../app/state'
import { Icon } from '../ui/Icon'
import { useNav, useSettingsSection, settingsSection, openSection, type SettingsSection } from '../app/nav'
import { useMediaQuery } from '../lib/hooks'
import { PHONE_LAYOUT } from '../ui/PhoneOrientation'
import { useShoulders } from '../input/gamepad'
import { enterPage } from '../input/spatial'
import { bump } from '../input/highlight'
import { useCouch } from '../input/couch'
import { shell } from '../shell/shell'
import { FilterDialog } from './settings/FilterEditor'
import { ServerPanel } from './settings/ServerPanel'
import { LibraryPanel } from './settings/LibraryPanel'
import { UsersPanel, ProfilePanel } from './settings/UsersPanel'
import { DevicesPanel } from './settings/DevicesPanel'
import { RemotePanel } from './settings/RemotePanel'
import { ParentalPanel } from './settings/ParentalPanel'
import { UpdatePanel, useUpdate } from './settings/UpdatePanel'
import { NotifyPanel } from './settings/NotifyPanel'
import { BackupPanel } from './settings/BackupPanel'
import { SourceDialog } from './settings/SourceDialog'
import { ControlsHelp } from './settings/ControlsPanel'
import { GeneralSettings } from './settings/GeneralPanel'
import { PlaybackSettings } from './settings/PlaybackPanel'
import { ScopeTag, type Scope } from './settings/parts'
import { ServerArtwork } from './settings/ArtworkPanel'
import { SportsSettings } from './settings/SportsPanel'
import { IptvManager } from './settings/IptvManager'
import { AddGuideDialog } from './settings/AddGuideDialog'
import { VersionsDialog } from './settings/VersionsDialog'
import { ChannelLookDialog } from './settings/ChannelLookDialog'
import { TeamsDialog } from './settings/TeamsDialog'

interface SectionDef {
  id: SettingsSection
  label: string
  icon: string
  blurb: string
  admin?: boolean
  server?: boolean
  /** Nothing for a child: other apps' logins (they are given what the profile may watch, whatever is shown here) */
  grown?: boolean
  /** Who its settings are for, said in its heading. None: it mixes them, and says so group by group. */
  scope?: Scope
}
interface SectionGroup { title: string, sections: SectionDef[] }
const GROUPS: SectionGroup[] = [
  {
    title: 'You',
    sections: [
      {
        id: 'profile',
        label: 'Profile',
        icon: 'user',
        blurb: 'Your name, password, switching profiles',
        server: true,
        scope: 'you',
      },
      {
        id: 'general',
        label: 'General',
        icon: 'settings',
        blurb: shell?.tv ? 'Theme, size on this screen, Home page, the guide' : 'Theme, TV layout, Home page, the guide',
        scope: 'you',
      },
      {
        id: 'playback',
        label: 'Playback',
        icon: 'play',
        blurb: 'Quality, even volume, language and subtitles',
        scope: 'you',
      },
      {
        id: 'controls',
        label: shell?.tv ? 'Controller' : 'Keyboard & controller',
        icon: 'sliders',
        blurb: shell?.tv ? 'Sounds, vibration, what each button does' : 'What each key and button does',
        scope: 'device',
      },
      {
        id: 'sports',
        label: 'Sports',
        icon: 'trophy',
        blurb: 'The Sports tab, leagues, scores and spoilers',
        scope: 'you',
      },
      {
        id: 'notify',
        label: 'Notifications',
        icon: 'bell',
        blurb: 'On your phone: games, recordings, the server',
        server: true,
        scope: 'you',
      },
    ],
  },
  // Where what you watch comes from, and how it is listed. Channels follows the sources its channels come
  // from: some of it is for one profile and some for everybody, but all of it is about the content. Posters &
  // details closes the group because it serves all of it: TMDB fills in for an IPTV provider's titles just as
  // it does for your own files.
  {
    title: 'Content',
    sections: [
      {
        id: 'iptv',
        label: 'IPTV Manager',
        icon: 'tv',
        blurb: 'Sources, guides, groups and channels: the lineup for everybody',
        admin: true,
        scope: 'all',
      },
      {
        id: 'library',
        label: 'Media library',
        icon: 'library',
        blurb: 'Local folders, and Plex, Jellyfin or Emby',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'art',
        label: 'Posters & details',
        icon: 'movie',
        blurb: 'Every movie and series: TMDB artwork, cast and summaries',
        scope: 'all',
      },
    ],
  },
  {
    title: 'Family',
    sections: [
      {
        id: 'users',
        label: 'Profiles',
        icon: 'users',
        blurb: 'Who uses this server, kids profiles',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'parental',
        label: 'Parental controls',
        icon: 'lock',
        blurb: 'PIN, locked channels and categories',
        admin: true,
        server: true,
        scope: 'all',
      },
    ],
  },
  {
    title: 'Server',
    sections: [
      {
        id: 'server',
        label: 'Streaming & recording',
        icon: 'server',
        blurb: 'Rewind buffer, recordings, converting, ffmpeg',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'backups',
        label: 'Backups',
        icon: 'disk',
        blurb: 'A copy every night, and going back to one',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'updates',
        label: 'Updates',
        icon: 'download',
        blurb: 'Which version this is, and whether there is a newer one',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'remote',
        label: 'Remote access',
        icon: 'network',
        blurb: 'Watching away from home, and what is allowed from out there',
        admin: true,
        server: true,
        scope: 'all',
      },
      {
        id: 'devices',
        label: 'Devices & apps',
        icon: 'devices',
        blurb: 'IPTV apps, Plex/Jellyfin, playlists',
        server: true,
        grown: true,
      },
    ],
  },
]

export function SettingsView () {
  const section = useSettingsSection()
  const dialog = useNav((s) => s.dialog)
  const admin = useIsAdmin()
  const kids = useApp((s) => !!s.user?.kids)
  const update = useUpdate(admin)
  const news = (x: SectionDef): SectionDef =>
    x.id === 'updates' && update?.isNew ? { ...x, blurb: `Version ${update.latest!.version} is out` } : x
  const groups = GROUPS.map((g) => ({
    ...g,
    sections: g.sections.filter((x) => (!x.admin || admin) && !(x.grown && kids)).map(news),
  })).filter((g) => g.sections.length)
  const all = groups.flatMap((g) => g.sections)
  const current = all.find((x) => x.id === section) ?? all[0]
  // Phones: Settings is a list of sections; picking one opens it full screen (Back returns to the list)
  const phone = useMediaQuery(PHONE_LAYOUT)
  // The same on a TV, where one thing at a time is easier to find your way around than two columns
  const couch = useCouch()
  const list = phone || couch
  const open = useNav((s) => !!s.section)
  useEffect(() => {
    if (list) document.querySelector('.content-body .page')?.scrollTo?.(0, 0)
  }, [list, open, current.id])
  // Back on the list: at the section you were in, also when LB / RB took you there
  const here = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (couch && !open) here.current?.focus({ preventScroll: true }) }, [couch, open])
  // A controller's LB / RB: the section before or after this one
  useShoulders((by) => {
    const next = all[all.indexOf(current) + by]
    if (!open) return
    if (!next) { bump(by < 0 ? 'left' : 'right'); return }
    settingsSection.set(next.id)
    enterPage('settings-panel')
  })
  if (list && !open) {
    return (
      <div
        key="list"
        className="page settings settings-home"
        data-nav-group="settings"
        data-nav-section="settings-nav"
        data-nav-default
      >
        {groups.map((g) => (
          <section key={g.title} className="sh-group">
            <h3 className="settings-group-title">{g.title}</h3>
            <div className="sh-list">
              {g.sections.map((x) => (
                <button
                  key={x.id}
                  ref={x.id === current.id ? here : undefined}
                  className="sh-row"
                  data-nav
                  data-nav-id={x.id}
                  onClick={() => { openSection(x.id); if (couch) enterPage('settings-panel') }}
                >
                  <span className="sh-icon"><Icon name={x.icon} size={19} /></span>
                  <span className="sh-text"><b>{x.label}</b><small>{x.blurb}</small></span>
                  <Icon name="right" size={18} className="sh-chev" />
                </button>
              ))}
            </div>
          </section>
        ))}
        <p className="muted small sh-version">
          {<>broadcastr {appStore.get().server?.version} · web build {__BUILD_ID__}</>}
        </p>
        {dialog?.kind === 'source' && <SourceDialog id={dialog.id} />}
        {dialog?.kind === 'filter' && <FilterDialog id={dialog.id} />}
        {dialog?.kind === 'addGuide' && <AddGuideDialog />}
      </div>
    )
  }

  return (
    <div key="section" className="page settings" data-nav-leave={list || undefined}>
      <div className="settings-layout">
        {!list && (
          <nav
            className="settings-nav"
            aria-label="Settings sections"
            data-nav-group="settings"
            data-nav-section="settings-nav"
            data-nav-default
          >
            <h1>Settings</h1>
            {groups.map((g) => (
              <div key={g.title} className="settings-group">
                <div className="settings-group-title">{g.title}</div>
                {g.sections.map((x) => (
                  <button
                    key={x.id}
                    className={'settings-tab' + (x.id === current.id ? ' active' : '')}
                    onClick={() => settingsSection.set(x.id)}
                    aria-current={x.id === current.id ? 'page' : undefined}
                  >
                    <Icon name={x.icon} size={18} />
                    <span><b>{x.label}</b><small>{x.blurb}</small></span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
        )}

        <div className="settings-panel" data-nav-section="settings-panel" data-nav-lines data-nav-default tabIndex={-1}>
          <header className="settings-panel-head">
            <h2>{current.label}</h2>
            <p className="muted">{current.blurb}{current.scope && <ScopeTag scope={current.scope} />}</p>
          </header>
          {current.id === 'general' && <GeneralSettings />}
          {current.id === 'profile' && <ProfilePanel />}
          {current.id === 'playback' && <PlaybackSettings />}
          {current.id === 'controls' && <ControlsHelp />}
          {current.id === 'sports' && <SportsSettings />}
          {current.id === 'updates' && <UpdatePanel />}
          {current.id === 'notify' && <NotifyPanel />}
          {current.id === 'iptv' && <IptvManager />}
          {current.id === 'library' && <LibraryPanel />}
          {current.id === 'art' && <ServerArtwork />}
          {current.id === 'server' && <ServerPanel />}
          {current.id === 'backups' && <BackupPanel />}
          {current.id === 'users' && <UsersPanel />}
          {current.id === 'parental' && <ParentalPanel />}
          {current.id === 'remote' && <RemotePanel />}
          {current.id === 'devices' && <DevicesPanel />}
          <p className="muted small">{<>broadcastr {appStore.get().server?.version} · web build {__BUILD_ID__}</>}</p>
        </div>
      </div>
      {dialog?.kind === 'source' && <SourceDialog id={dialog.id} />}
      {dialog?.kind === 'filter' && <FilterDialog id={dialog.id} />}
      {dialog?.kind === 'addGuide' && <AddGuideDialog />}
      {dialog?.kind === 'versions' && <VersionsDialog id={dialog.id} />}
      {dialog?.kind === 'channelLook' && <ChannelLookDialog id={dialog.id} />}
      {dialog?.kind === 'teams' && <TeamsDialog league={dialog.league} />}
    </div>
  )
}

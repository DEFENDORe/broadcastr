// The app's shell: who may come in (sign-in, set-up), the page that is open with the menus around it, the player,
// and whatever is shown over all of it.

import { useEffect, useMemo, Suspense, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMediaQuery } from '../lib/hooks'
import { keepScreenOn } from '../lib/screenOn'
import { PhoneOrientation, PHONE_LAYOUT } from '../ui/PhoneOrientation'
import { PinPrompt } from '../ui/PinPrompt'
import { QuestionBox } from '../ui/Question'
import { isIos } from '../player/engines'
import { Asleep, SleepNote } from '../player/SleepNote'
import { useApp, useSettings, appStore } from './state'
import { SetupScreen, ProfilePicker, OfflineScreen } from '../views/SignIn'
import { closeDialog, useNav, replaceView } from './nav'
import { lazyView } from './lazyView'
import { Guarded } from './Guarded'
import { useFirstRun } from './firstRun'
import { itemTitle, usePlayer, playerStore } from '../player/state'
import { player, smallMode } from '../player/controller'
import { shell } from '../shell/shell'
import { useCouch } from '../input/couch'
import { ButtonHints } from '../ui/ButtonHints'
import { PlayerFrame } from '../player/PlayerFrame'
import { RemoteBar } from '../ui/Remote'
import { LiveView } from '../views/LiveView'
import { GlobalDialogs } from '../views/programme/ProgrammeDialog'
import { installCouchScreen } from './couchScreen'
import { installShortcuts } from './shortcuts'
import { NAV, SETTINGS_ITEM, pageName } from './sections'
import { useTheme } from './theme'
import { PhoneTabs, PhoneTop } from './Phone'
import { RailImport, RailCast, RailNowPlaying, RailItem } from './Rail'

const HomeView = lazyView(() => import('../views/HomeView').then((m) => m.HomeView))
const VodView = lazyView(() => import('../views/VodView').then((m) => m.VodView))
const SportsView = lazyView(() => import('../views/SportsView').then((m) => m.SportsView))
const SearchView = lazyView(() => import('../views/SearchView').then((m) => m.SearchView))
const RecordingsView = lazyView(() => import('../views/RecordingsView').then((m) => m.RecordingsView))
const ActivityView = lazyView(() => import('../views/ActivityView').then((m) => m.ActivityView))
const FirstRun = lazyView(() => import('../views/FirstRun').then((m) => m.FirstRun))
const SettingsView = lazyView(() => import('../views/SettingsView').then((m) => m.SettingsView))

export function App () {
  const ready = useApp((s) => s.ready)
  const auth = useApp((s) => s.auth)
  const online = useApp((s) => s.online)
  const sources = useApp((s) => s.sources.length)
  const adding = useFirstRun().sourceId !== undefined
  const view = useNav((s) => s.view)
  const theme = useTheme()
  const item = usePlayer((s) => !!s.item)
  const playingTitle = usePlayer((s) => (s.item ? itemTitle(s.item) : ''))
  const mode = usePlayer((s) => s.mode)
  const itemKind = usePlayer((s) => s.item?.kind)
  // Only whether anything is importing: the progress itself (a message per batch) is RailImport's
  // business, so an import running in the background doesn't redraw the whole app many times a second
  const busy = useApp((s) => Object.keys(s.imports).length > 0)
  const recording = usePlayer((s) => !!s.recording)
  const sportsOn = useSettings((s) => s.sportsEnabled)
  const phone = useMediaQuery(PHONE_LAYOUT)
  const couch = useCouch()
  const homeOn = useSettings((s) => s.showHome)
  const nav = useMemo(
    () => NAV.filter((n) => (n.view !== 'sports' || sportsOn) && (n.view !== 'home' || homeOn)),
    [sportsOn, homeOn]
  )
  // A page that is turned off: the guide instead
  const off = (view === 'sports' && !sportsOn) || (view === 'home' && !homeOn)
  useEffect(() => { if (ready && auth === 'ok' && off) replaceView('live') }, [ready, auth, off])

  // (what a screen reader says of the page, and what the browser's history and tabs call it)
  const page = auth !== 'ok' ? '' : pageName(view)
  useEffect(() => { document.title = page ? `${page} · broadcastr` : 'broadcastr' }, [page])
  // Phones: the browser's own bars take the colour of the app's bars (Safari tints its toolbar with it)
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]')
    if (!meta) return
    const bar = getComputedStyle(document.documentElement).getPropertyValue('--bg2').trim()
    meta.setAttribute('content', phone && bar ? bar : theme === 'light' ? '#f4f6f9' : '#0d1117')
  }, [theme, phone])
  useEffect(() => installShortcuts(), [])
  useEffect(() => installCouchScreen(), [])
  // (for what lies over the picture and is turned with it on a phone held upright: see `OnTop`)
  useEffect(() => {
    document.documentElement.classList.toggle('picture-full', item && mode === 'full')
  }, [item, mode])
  // A TV app keeps the screen from dimming while something plays (a console only does that for games)
  const playing = usePlayer((s) =>
    !!s.item && (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading'))
  useEffect(() => { shell?.keepAwake?.(playing) }, [playing])
  // In a browser: a phone goes dark while a video plays without its sound, unless it is asked not to
  useEffect(() => { keepScreenOn(playing) }, [playing])

  // The small player: live TV docks at the top of Live TV; everything else is the bar along the
  // bottom (TV layout: the picture in the corner)
  useEffect(() => {
    const p = playerStore.get()
    if (!p.item || p.mode === 'full') return
    const want = smallMode(p.item, view)
    if (p.mode !== want) player.setMode(want)
  }, [view, item, itemKind, mode])

  if (!ready) return <div className="boot"><div className="spinner" /></div>
  if (auth === 'setup') return <><SetupScreen /><Toast /></>
  if (auth === 'login') return <><ProfilePicker /><PinPrompt /><Toast /></>
  if (auth === 'offline') return <><OfflineScreen /><Toast /></>

  const firstRun = (!sources || adding) && view !== 'settings'
  const body = firstRun
    ? <FirstRun />
    : view === 'live' || off ? <LiveView />
      : view === 'home' ? <HomeView />
      : view === 'sports' ? <SportsView />
      : view === 'movies' ? <VodView kind="movie" key="movie" />
        : view === 'series' ? <VodView kind="series" key="series" />
          : view === 'search' ? <SearchView />
            : view === 'recordings' ? <RecordingsView />
            : view === 'activity' ? <ActivityView />
              : <SettingsView />

  // The big player covers the whole window, so everything under it can skip layout and painting.
  // Not on iPhones and iPads: there the page under the player gets turned with the phone while it
  // is skipped, and Safari is known to keep old sizes after a turn (see the nudge in PlayerFrame).
  // The saving is for big desktop windows; a phone doesn't need it.
  const covered = item && mode === 'full' && !isIos()

  return (
    <div className={'app' + (covered ? ' covered' : '')}>
      {phone ? <PhoneTabs view={view} homeOn={homeOn} /> : (
      <nav className="rail" aria-label="Main" data-nav-group="rail" data-nav-section="rail" data-nav-entry="chosen">
        <div className="brand">
          <img className="brand-icon" src="favicon.svg" alt="" width={34} height={34} />
          <span>broadcastr</span>
        </div>
        <div className="rail-main">
          {item && (
            <RailNowPlaying title={playingTitle} />
          )}
          {nav.map((n) => (
            <div key={n.view} className="rail-group">
              <RailItem item={n} view={view} recording={recording} />
              {n.children && (
                <div className="rail-kids">
                  {n.children.map((c) => <RailItem key={c.view} item={c} view={view} recording={recording} />)}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="rail-end">
          {busy && <RailImport />}
          {!couch && <RailCast />}
          <RailItem item={SETTINGS_ITEM} view={view} recording={recording} busy={busy} />
        </div>
      </nav>
      )}
      <main className="content">
        {!online && <div className="offline-bar">Lost the connection to the server. Reconnecting…</div>}
        {phone && (
          <PhoneTop
            view={view}
            sportsOn={sportsOn}
            busy={busy}
            recording={recording}
            playing={item ? playingTitle : undefined}
          />
        )}
        <div className="content-body" data-nav-section="page">
          <Guarded key={firstRun ? 'first' : view} what={firstRun ? 'first' : view}>
            <Suspense fallback={<div className="boot"><div className="spinner" /></div>}>{body}</Suspense>
          </Guarded>
        </div>
        {item && mode === 'mini' && (
          <Guarded what="small player" close={() => player.stop()}><PlayerFrame variant="mini" /><SleepNote /></Guarded>
        )}
        {couch ? null : <RemoteBar />}
        {couch && <ButtonHints firstRun={firstRun} />}
      </main>
      {item && mode === 'full' && (
        <Guarded what="player" over close={() => player.stop()}><PlayerFrame variant="full" /></Guarded>
      )}
      <Guarded what="dialog" over close={closeDialog}><GlobalDialogs /></Guarded>
      <OnTop><PinPrompt /></OnTop>
      <OnTop><QuestionBox /></OnTop>
      <OnTop><Asleep /></OnTop>
      <PhoneOrientation />
      <OnTop><Toast /></OnTop>
    </div>
  )
}

/**
 * Over everything, the dialogs that are put on the body included (a person's page, the streams of a game): inside
 * the app they lay behind those, and "keep watching?" could be neither seen nor answered. Each by itself, so that
 * whatever comes last is the last on the page, which is what has the keys (`isTopScope` in input/onPage.ts).
 */
const OnTop = ({ children }: { children: ReactNode }) => createPortal(children, document.body)

function Toast () {
  const t = useApp((s) => s.toast)
  if (!t) return null
  return (
    <div key={t.id} className={'toast ' + (t.kind || '')} role="status">
      {t.text}
      {t.action && (
        <button className="btn small" onClick={() => { appStore.set({ toast: null }); t.action!.run() }}>
          {t.action.label}
        </button>
      )}
    </div>
  )
}

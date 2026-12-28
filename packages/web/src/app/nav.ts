// Navigation state, wired to browser history so Back / Escape / controller B work everywhere.

import type { Channel, ItemKind } from '@broadcastr/core/types'
import { createStore, useStore } from '../lib/store'
import { appStore, type View } from './state'
import { Steps, type Step } from './steps'
import { leaveFull } from '../player/controller'
import { leaveScreen } from '../player/pictureScreen'
import { playerStore } from '../player/state'
import { isCouch } from '../input/couch'
import { shell } from '../shell/shell'

export interface NavState {
  view: View
  /** Open detail page: series or movie id */
  detail: { kind: 'series' | 'movie', id: string } | null
  /** Overlay dialogs (remote: the remote of another device, and the list of them) */
  dialog: { kind: 'source', id?: string }
    | { kind: 'filter', id: string }
    | { kind: 'addGuide' }
    | { kind: 'programme' }
    | { kind: 'guideMatch' }
    | { kind: 'versions', id: string }
    | { kind: 'channelLook', id: string }
    | { kind: 'arrange', list: string, name: string }
    | { kind: 'teams', league: string }
    | { kind: 'myGroups', of: ItemKind, edit?: string }
    | { kind: 'putInGroups', of: ItemKind, ids: string[], name: string }
    | { kind: 'byTime', channel?: Channel }
    | { kind: 'remote' }
    | null
  /** Phones and the TV layout: a Settings section is open (Settings itself is the list of sections) */
  section?: boolean
  /** Movies and Series, browsed as rows: the whole of one row is open as a list (Back returns to the rows) */
  shelf?: { key: string, name: string } | null
}

/** Pages that moved: Reminders is the "Coming up" tab of Recordings */
const MOVED_VIEWS: Partial<Record<View, View>> = { reminders: 'recordings' }
// Where you last were; a TV app is started afresh each time somebody sits down to watch, and opens on Home
const savedView = shell?.tv ? 'home' : (localStorage.getItem('broadcastr.view') as View) || 'home'
const initialView = MOVED_VIEWS[savedView] ?? savedView
export const navStore = createStore<NavState>({ view: initialView, detail: null, dialog: null })
export const useNav = <S>(sel: (s: NavState) => S) => useStore(navStore, sel)

const isFull = () => { const p = playerStore.get(); return !!p.item && p.mode === 'full' }
/** Out of the full-screen picture, and of the browser's full screen if that was for the picture */
const outOfFull = () => { leaveFull(); leaveScreen() }

const steps = new Steps<NavState>({
  history,
  show: (state) => {
    // (the store merges: anything the state doesn't have is cleared, not kept)
    navStore.set({ section: false, shelf: null, ...state })
    localStorage.setItem('broadcastr.view', state.view)
  },
  full: isFull,
  leaveFull: outOfFull,
  who: () => appStore.get().user?.id,
  bare: (state) => ({ view: state.view, detail: null, dialog: null }),
  closed: (state) => ({ ...state, dialog: null }),
  same: (a, b) => a.view === b.view && a.detail?.id === b.detail?.id && !!a.section === !!b.section
    && a.shelf?.key === b.shelf?.key && !a.dialog && !b.dialog,
  load: Math.random().toString(36).slice(2),
  steps: !shell?.tv,
  later: (fn, ms) => setTimeout(fn, ms),
}, navStore.get())
/** How many steps into the app's own history the page on screen is: Back to a page finds it at the same number */
export const stepsIn = () => steps.depth

const push = (state: NavState) => steps.push(state)

export const navigate = (asked: View) => {
  if (asked === 'reminders') recordingsTab.set('upcoming')
  const view = MOVED_VIEWS[asked] ?? asked
  const s = navStore.get()
  if (s.view === view && !s.detail && !s.dialog && !s.section && !s.shelf) return
  push({ view, detail: null, dialog: null, section: false, shelf: null })
}
/** In place of a page that has been turned off: Back must not lead to it again */
export function replaceView (view: View) {
  steps.replace({ view, detail: null, dialog: null, section: false, shelf: null })
}
/**
 * Where a title's page was opened from: the copies of it that are in that category (others show
 * greyed out on the page, "not in Action"). Null: opened from search, Continue watching and so on.
 */
export const detailContext = createStore<{ from: { ids: string[], name: string } | null }>({ from: null })
export const openDetail = (kind: 'series' | 'movie', id: string, from?: { ids: string[], name: string }) => {
  detailContext.set({ from: from ?? null })
  push({ ...navStore.get(), detail: { kind, id } })
}
/** A title's page from anywhere (search, recommendations, activity): one Back step returns there */
export const openTitle = (kind: 'series' | 'movie', id: string) => {
  detailContext.set({ from: null })
  const view: View = kind === 'movie' ? 'movies' : 'series'
  const s = navStore.get()
  // (from another page, a row that was open on this one has nothing to do with it)
  push({ ...s, view, detail: { kind, id }, dialog: null, section: false, shelf: s.view === view ? s.shelf : null })
}
/** The whole of a row of Movies or Series, as a list: one Back step returns to the rows */
export const openShelf = (shelf: { key: string, name: string }) => push({ ...navStore.get(), shelf })
/** Views that show the player docked at the top instead of the corner mini player */
;(globalThis as { __broadcastrView?: () => string }).__broadcastrView = () => navStore.get().view

export const openDialog = (dialog: NavState['dialog']) => push({ ...navStore.get(), dialog })

/** Settings is split into sections; this is the one on screen. */
export type SettingsSection = 'general' | 'profile' | 'playback' | 'controls' | 'sports'
  | 'iptv' | 'library' | 'art' | 'users' | 'parental' | 'server' | 'backups' | 'remote' | 'devices' | 'notify'
  | 'updates'
/** Sections from before Settings was regrouped, and where they went */
const MOVED: Record<string, SettingsSection> = {
  sources: 'iptv',
  guides: 'iptv',
  channels: 'iptv',
  data: 'profile',
  guide: 'general',
  device: 'general',
}
/** (kept for as long as the page's tab is there: loaded anew, it is on the section it was on) */
const SECTION = 'bcr.settings.section'
const savedSection = (() => {
  try { return sessionStorage.getItem(SECTION) as SettingsSection | null } catch { return null }
})()
const sectionStore = createStore<{ section: SettingsSection }>({ section: savedSection || 'profile' })
export const settingsSection = {
  set: (asked: SettingsSection | keyof typeof MOVED) => {
    const section = MOVED[asked] ?? asked as SettingsSection
    sectionStore.set({ section })
    try { sessionStorage.setItem(SECTION, section) } catch { /* storage off */ }
  },
}
export const useSettingsSection = () => useStore(sectionStore, (s) => s.section)
/** Recordings has three tabs: what's recorded, what's coming up (scheduled recordings and reminders), series rules */
export type RecordingsTab = 'recorded' | 'upcoming' | 'series'
const savedTab = (() => {
  try { return sessionStorage.getItem('bcr.recordings.tab') as RecordingsTab | null } catch { return null }
})()
const tabStore = createStore<{ tab: RecordingsTab }>({
  tab: savedTab === 'upcoming' || savedTab === 'series' ? savedTab : 'recorded',
})
export const recordingsTab = {
  set: (tab: RecordingsTab) => {
    tabStore.set({ tab })
    try { sessionStorage.setItem('bcr.recordings.tab', tab) } catch { /* storage off */ }
  },
}
export const useRecordingsTab = () => useStore(tabStore, (s) => s.tab)

/** Phones and the TV layout, where Settings is a list: opens a section full screen (Back returns to the list) */
export const openSection = (section: SettingsSection) => {
  settingsSection.set(section)
  if (!navStore.get().section) push({ ...navStore.get(), section: true })
}
/** Opens Settings at a section (e.g. the "Leagues…" link in Sports). */
export const openSettings = (section: SettingsSection = 'general') => {
  settingsSection.set(section)
  // (where Settings is a list, one step and not two: Back returns to the page that led here, not to the list)
  if (isCouch() || matchMedia('(max-width: 900px)').matches) {
    const s = navStore.get()
    if (s.view === 'settings' && s.section && !s.dialog) return
    push({ view: 'settings', detail: null, dialog: null, section: true, shelf: null })
  } else navigate('settings')
}

/** Back: out of the full-screen player, a dialog, a title's page. False when there was nothing to leave. */
export function goBack (): boolean {
  // Leave full-screen player first
  if (isFull()) { outOfFull(); return true }
  if (steps.back()) return true
  const s = navStore.get()
  if (s.dialog) { navStore.set({ dialog: null }); return true }
  if (s.detail) { navStore.set({ detail: null }); return true }
  return false
}

export function closeDialog () {
  // (closed already, and only not off the screen yet: a second click must not take the page as well)
  if (!navStore.get().dialog || steps.leaving) return
  if (!steps.back()) navStore.set({ dialog: null })
}

export function installHistory () {
  // Loaded anew (F5, or by itself after an update), the page is where it was. A TV app starts on Home.
  steps.start(!shell?.tv)
  window.addEventListener('popstate', (e) => steps.popped(e.state as Step<NavState> | null))
  playerStore.subscribe(followFull)
  // Not for somebody else, though: another profile was picked, and what the last one had open is not theirs
  const stop = appStore.subscribe(() => {
    const me = appStore.get().user?.id
    if (!me) return
    stop()
    steps.signedIn(me)
  })
}

let wasFull = false
function followFull () {
  const now = isFull()
  if (now === wasFull) return
  wasFull = now
  steps.changed()
}

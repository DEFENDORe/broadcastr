// Navigation state, wired to browser history so Back / Escape / controller B work everywhere.

import type { ItemKind } from '@broadcastr/core/types'
import { createStore, useStore } from '../lib/store'
import type { View } from './state'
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

let depth = 0
/** How many steps into the app's own history the page on screen is: Back to a page finds it at the same number */
export const stepsIn = () => depth

function push (state: NavState) {
  navStore.set(state)
  localStorage.setItem('broadcastr.view', state.view)
  depth++
  history.pushState({ broadcastr: state, depth }, '')
}

export const navigate = (asked: View) => {
  if (asked === 'reminders') recordingsTab.set('upcoming')
  const view = MOVED_VIEWS[asked] ?? asked
  const s = navStore.get()
  if (s.view === view && !s.detail && !s.dialog && !s.section && !s.shelf) return
  push({ view, detail: null, dialog: null, section: false, shelf: null })
}
/** In place of a page that has been turned off: Back must not lead to it again */
export function replaceView (view: View) {
  const state: NavState = { view, detail: null, dialog: null, section: false, shelf: null }
  navStore.set(state)
  localStorage.setItem('broadcastr.view', view)
  history.replaceState({ broadcastr: state, depth }, '')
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
  | 'iptv' | 'library' | 'art' | 'users' | 'parental' | 'server' | 'backups' | 'devices' | 'notify' | 'updates'
/** Sections from before Settings was regrouped, and where they went */
const MOVED: Record<string, SettingsSection> = {
  sources: 'iptv',
  guides: 'iptv',
  channels: 'iptv',
  data: 'profile',
  guide: 'general',
  device: 'general',
}
const sectionStore = createStore<{ section: SettingsSection }>({ section: 'profile' })
export const settingsSection = {
  set: (section: SettingsSection | keyof typeof MOVED) =>
    sectionStore.set({ section: MOVED[section] ?? section as SettingsSection }),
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
  navigate('settings')
  if (isCouch() || matchMedia('(max-width: 900px)').matches) openSection(section)
}

/** Back: out of the full-screen player, a dialog, a title's page. False when there was nothing to leave. */
export function goBack (): boolean {
  // Leave full-screen player first
  const p = playerStore.get()
  if (p.item && p.mode === 'full') {
    leaveFull()
    // (out of the browser's full screen too, if that was for the picture: a window that had it keeps it)
    leaveScreen()
    return true
  }
  const s = navStore.get()
  if (depth > 0) { history.back(); return true }
  if (s.dialog) { navStore.set({ dialog: null }); return true }
  if (s.detail) { navStore.set({ detail: null }); return true }
  return false
}

export function closeDialog () {
  if (depth > 0 && navStore.get().dialog) history.back()
  else navStore.set({ dialog: null })
}

export function installHistory () {
  history.replaceState({ broadcastr: navStore.get(), depth: 0 }, '')
  window.addEventListener('popstate', (e) => {
    const st = e.state?.broadcastr as NavState | undefined
    depth = e.state?.depth ?? 0
    if (st) {
      // (the store merges: anything the saved state doesn't have is cleared, not kept)
      navStore.set({ section: false, shelf: null, ...st })
      localStorage.setItem('broadcastr.view', st.view)
    }
  })
}

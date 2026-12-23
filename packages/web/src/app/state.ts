// App-wide state: the profile's settings, and what the app knows of the server. Changing things is in actions.ts.

import { createStore, useStore } from '../lib/store'
import type { Source, EpgSource, User } from '@broadcastr/core/types'
import { DEFAULT_PREFS, type UserPrefs } from '@broadcastr/core/prefs'

/** The signed-in profile's preferences (kept on the server) */
export type Settings = UserPrefs

const DEFAULT_SETTINGS: Settings = { ...DEFAULT_PREFS }

export const settingsStore = createStore<Settings>({ ...DEFAULT_SETTINGS })
export const useSettings = <S>(sel: (s: Settings) => S) => useStore(settingsStore, sel)

export type View = 'home' | 'live' | 'sports' | 'movies' | 'series' | 'search' | 'recordings' | 'reminders'
  | 'activity' | 'settings' | 'library'

export interface ImportState {
  sourceId: string
  kind: 'content' | 'epg'
  phase: string
  percent?: number
  detail?: string
  error?: string
}

export interface ServerStatus {
  app: string
  version: string
  serverId: string
  setup: boolean
  owner: boolean
  /** This device is the server's own computer (an admin profile without a password only opens there) */
  local?: boolean
  users: { id: string, name: string, color?: string, hasPassword?: boolean, role: string, kids?: boolean }[]
  me: { id: string, name: string } | null
  ffmpeg: boolean
  /** A parental PIN is set (locks are possible, grown-up profiles need it) */
  parentalPin?: boolean
}

export interface AppState {
  ready: boolean
  /** Signing in to the server */
  auth: 'checking' | 'setup' | 'login' | 'ok' | 'offline'
  sources: Source[]
  epgSources: EpgSource[]
  imports: Record<string, ImportState>
  /** Bumped per table whenever data changes, so views re-query */
  versions: Record<string, number>
  toast: { id: number, text: string, kind?: 'error' | 'info', action?: { label: string, run: () => void } } | null
  user: User | null
  server: ServerStatus | null
  /** Lets media URLs work outside the app (VLC links) */
  streamToken: string
  /** Desktop app window (may switch profiles without passwords) */
  owner: boolean
  tmdb: boolean
  online: boolean
  bootError: string | null
}

export const appStore = createStore<AppState>({
  ready: false,
  auth: 'checking',
  sources: [],
  epgSources: [],
  imports: {},
  versions: {},
  toast: null,
  user: null,
  server: null,
  streamToken: '',
  owner: false,
  tmdb: false,
  online: true,
  bootError: null,
})
export const useApp = <S>(sel: (s: AppState) => S) => useStore(appStore, sel)
export const useIsAdmin = () => useApp((s) => s.user?.role === 'admin')

export const bump = (tables: string[]) => appStore.set((s) => {
  const versions = { ...s.versions }
  for (const t of tables) versions[t] = (versions[t] || 0) + 1
  return { versions }
})

let toastId = 0
export function toast (text: string, kind: 'error' | 'info' = 'info', action?: { label: string, run: () => void }) {
  const id = ++toastId
  appStore.set({ toast: { id, text, kind, action } })
  setTimeout(() => {
    if (appStore.get().toast?.id === id) appStore.set({ toast: null })
    // (long enough to be read)
  }, action ? 15000 : Math.max(kind === 'error' ? 7000 : 3500, text.length * 60))
}

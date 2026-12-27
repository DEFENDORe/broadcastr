// Dark, light, or as the device itself is: a choice of the device in hand, since the same profile may be on a phone
// that goes light by day and on a TV in a dark room.
//
// It was the profile's once. A device that was in use before this keeps what it had (`profile`) until somebody
// chooses here: an app that turns light by itself after an update looks broken. A new one goes by the device.
// A TV app stays dark unless it is told otherwise: what a TV's own setting says is about its menus.

import { useEffect } from 'react'
import { shell } from '../shell/shell'
import { createStore, useStore } from '../lib/store'
import { useMediaQuery } from '../lib/hooks'
import { useSettings } from './state'

export type ThemeChoice = 'auto' | 'dark' | 'light'
const KEY = 'broadcastr.theme'

function kept (): ThemeChoice | 'profile' {
  try {
    const at = localStorage.getItem(KEY)
    if (at === 'auto' || at === 'dark' || at === 'light' || at === 'profile') return at
    // (anything of ours kept here: this device was in use before there was this choice)
    const used = Object.keys(localStorage).some((k) => /^(broadcastr|bcr)\./.test(k))
    const first = used ? 'profile' : 'auto'
    localStorage.setItem(KEY, first)
    return first
  } catch { return 'auto' }
}
const store = createStore({ choice: kept() })

/** What is chosen here, for its row in Settings */
export function useThemeChoice (): ThemeChoice {
  const choice = useStore(store, (s) => s.choice)
  const profile = useSettings((s) => s.theme)
  if (choice === 'profile') return profile
  return choice === 'auto' && shell?.tv ? 'dark' : choice
}

export function chooseTheme (choice: ThemeChoice) {
  store.set({ choice })
  try { localStorage.setItem(KEY, choice) } catch { /* as good as it gets: until the page is closed */ }
}

/** The theme the page is drawn in, put on the page for the styles */
export function useTheme (): 'dark' | 'light' {
  const choice = useThemeChoice()
  const light = useMediaQuery('(prefers-color-scheme: light)')
  const theme = choice === 'auto' ? (light ? 'light' : 'dark') : choice
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  return theme
}

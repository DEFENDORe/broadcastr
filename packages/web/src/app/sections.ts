// The pages of the app, as the menus list them.

import { appStore, type View } from './state'

export interface NavItem {
  view: View
  label: string
  icon: string
  /** What the page is for (tooltip) */
  tip?: string
  children?: NavItem[]
}

// The side rail (computers and tablets). Recordings (with reminders and everything else that's coming
// up) sits under Live TV; Home and Sports can be turned off.
export const NAV: NavItem[] = [
  {
    view: 'home',
    label: 'Home',
    icon: 'home',
    tip: 'What you were watching, your channels and what is on them, new episodes and games',
  },
  { view: 'search', label: 'Search', icon: 'search', tip: 'Search channels, the TV guide, movies and series' },
  {
    view: 'live', label: 'Live TV', icon: 'live', tip: 'The TV guide and your channels',
    children: [
      {
        view: 'recordings',
        label: 'Recordings',
        icon: 'recordings',
        tip: 'Recordings, what is set to record, series you record and reminders',
      },
    ],
  },
  {
    view: 'sports',
    label: 'Sports',
    icon: 'trophy',
    tip: "Today's games and scores, and which of your channels show them",
  },
  { view: 'movies', label: 'Movies', icon: 'movie', tip: 'Movies from your providers and your own library' },
  { view: 'series', label: 'Series', icon: 'series', tip: 'Shows from your providers and your own library' },
  {
    view: 'activity',
    label: 'Activity',
    icon: 'chart',
    tip: 'What is playing on the server right now, how the server is doing, and what has been watched',
  },
]
export const SETTINGS_ITEM: NavItem = {
  view: 'settings',
  label: 'Settings',
  icon: 'settings',
  tip: 'Sources, guides, profiles, playback and everything else',
}

/** On a TV, picking a page also takes you into it: to its groups first, where it has them, to pick what to look at */
export const opensOnGroups = (view: View) =>
  ['live', 'movies', 'series'].includes(view) && appStore.get().sources.length > 0

/** What a page is called */
export const pageName = (view: View) =>
  [...NAV.flatMap((n) => [n, ...(n.children ?? [])]), SETTINGS_ITEM].find((n) => n.view === view)?.label ?? ''

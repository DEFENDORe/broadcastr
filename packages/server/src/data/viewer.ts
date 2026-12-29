// Whoever a list is made for: whose it is, their settings, and what a kids profile may see.

import type { UserPrefs } from '@broadcastr/core/prefs'

export interface Viewer {
  id: string
  prefs: UserPrefs
  kids?: boolean
  /** Kids profile: highest age rating shown (1–3) */
  maxRating?: number
  /** Kids profile: show titles with no rating */
  allowUnrated?: boolean
}

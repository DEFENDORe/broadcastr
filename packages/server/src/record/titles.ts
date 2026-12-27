// Telling whether two programmes in the guide are the same one, by what they are called.

import type { Programme } from '@broadcastr/core/types'
import { MINUTE } from '@broadcastr/core/lib/util'

/** A title without an episode number is a film, rather than the news, when it lasts this long */
const FILM = 75 * MINUTE

export type Showing = Pick<Programme, 'title' | 'start' | 'stop' | 'sub' | 'ep' | 'desc'>

/** A title as it is compared: no accents, no "New:", no punctuation */
export const normTitle = (t: string) =>
  t.toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/^(new|live|premiere)\s*[:|-]\s*/i, '')
    // (letters of any alphabet: "Новости" is a title too)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()

/** Is this another showing of the very same thing (not just another edition of the news)? */
export function sameThing (a: Showing, b: Showing) {
  if (normTitle(a.title) !== normTitle(b.title)) return false
  if (a.ep && b.ep) return a.ep === b.ep
  if (a.sub && b.sub) return normTitle(a.sub) === normTitle(b.sub)
  if (a.ep || b.ep || a.sub || b.sub) return false
  if (a.desc && b.desc) return a.desc === b.desc
  return a.stop - a.start >= FILM && b.stop - b.start >= FILM
}

/** Do two showings share more than half of the shorter one's time? (One that follows another may overlap a little.) */
export function mostlyTogether (a: Pick<Showing, 'start' | 'stop'>, b: Pick<Showing, 'start' | 'stop'>) {
  const shared = Math.min(a.stop, b.stop) - Math.max(a.start, b.start)
  return shared * 2 > Math.min(a.stop - a.start, b.stop - b.start)
}

/** The longest plain word of a title (the one fewest other titles share), for searching the guide */
export function tellingWord (title: string) {
  const words = title.trim().split(/\s+/)
  const plain = words.filter((w) => /^[a-z0-9]+$/i.test(w)).sort((a, b) => b.length - a.length)
  return plain[0] ?? words[0]
}

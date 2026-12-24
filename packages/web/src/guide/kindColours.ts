// The colour a kind of programme has in the guide: its own, or the one somebody chose for it, or none. The
// styles read them from the page (--k-sports …), so nothing in the guide is drawn again for a new colour; a kind
// without one, or all of them turned off, is left off the programme altogether (`shownKinds`).

import { KINDS, type Kind } from '@broadcastr/core/lib/genre'

/** What a kind may be given: a name people read, and the colour */
export const PALETTE: [string, string, string][] = [
  ['green', 'Green', '#2fbf71'], ['blue', 'Blue', '#4a90e2'], ['orange', 'Orange', '#f5a623'],
  ['purple', 'Purple', '#b05cff'], ['pink', 'Pink', '#ff5fa2'], ['teal', 'Teal', '#14c4c9'],
  ['red', 'Red', '#ff5a52'], ['yellow', 'Yellow', '#f2d13c'], ['grey', 'Grey', '#8a93a6'],
]
/** No colour for this kind */
export const OFF = 'off'

/** Each kind's own (the same as in the styles, which have them for a page that chose nothing) */
export const OWN: Record<Kind, string> = {
  sports: 'green', news: 'blue', kids: 'orange', movie: 'purple', music: 'pink', docs: 'teal', series: 'grey',
}

/** The kinds that have a colour in the guide */
export function shownKinds (on: boolean, chosen: Record<string, string>): Set<string> {
  return new Set(on ? KINDS.map(([k]) => k).filter((k) => chosen[k] !== OFF) : [])
}

/** Tells the styles the colours that were chosen (and takes back those that no longer are) */
export function applyKindColours (chosen: Record<string, string>, root = document.documentElement) {
  for (const [kind] of KINDS) {
    const hex = PALETTE.find(([key]) => key === chosen[kind])?.[2]
    if (hex) root.style.setProperty('--k-' + kind, hex)
    else root.style.removeProperty('--k-' + kind)
  }
}

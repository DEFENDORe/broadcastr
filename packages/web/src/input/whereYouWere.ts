// Where you were: the last item focused in each group and pane, and a short trail of recent stops, so that coming
// back lands where you left.

import { FOCUSABLE, shown, standalone, within, groupOf, sectionOf, inMenu } from './onPage'

interface Stop {
  el: HTMLElement
  group?: string
  id?: string
  /** it was in a dialog (or the full-screen player) */
  scoped?: boolean
  /** it was in the side menu or the groups */
  menu?: boolean
}
const memory = new Map<string, Stop>()
export const sections = new Map<string, Stop>()
export const trail: Stop[] = []

export function remember (el: HTMLElement) {
  const g = groupOf(el)
  const stop: Stop = {
    el,
    group: g?.dataset.navGroup,
    id: el.dataset.navId,
    scoped: !!el.closest('[data-nav-scope]'),
    menu: inMenu(el),
  }
  if (stop.group) memory.set(stop.group, stop)
  const sec = sectionOf(el)?.dataset.navSection
  if (sec) sections.set(sec, stop)
  // (nobody goes back to a key of the on-screen keyboard, and a PIN typed there was a dozen of them)
  if (trail[trail.length - 1]?.el === el || el.closest('.osk')) return
  trail.push(stop)
  if (trail.length <= 16) return
  // One that was in a dialog goes before one on the page. A long stay in a dialog (a list of teams, or typing on
  // the on-screen keyboard, where every key is a stop) pushed out the place Back returns to, and closing it put
  // the highlight at the top of the page.
  // (the last place in each dialog that is still open stays: a folder was picked over a form, and closing that put the
  // highlight on the form's first box)
  const boxOf = (s: Stop) => s.el.closest('[data-nav-scope]')
  const inDialog = trail.findIndex((s, i) => s.scoped && i < trail.length - 1
    && (!s.el.isConnected || trail.some((x, j) => j > i && boxOf(x) === boxOf(s))))
  trail.splice(Math.max(0, inDialog), 1)
}

export function find (stop: Stop, sc: HTMLElement | Document): HTMLElement | null {
  if (stop.el.isConnected && within(sc, stop.el) && shown(stop.el) && standalone(stop.el)) return stop.el
  if (!stop.group || !stop.id) return null
  for (const g of sc.querySelectorAll<HTMLElement>(`[data-nav-group="${CSS.escape(stop.group)}"]`)) {
    const el = g.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(stop.id)}"]`)
    if (el && shown(el)) return el
  }
  return null
}

/** The id of the item last focused in a group (for a list that wants to scroll back to it) */
export const lastInGroup = (group: string) => memory.get(group)?.id

/** A group's chosen item: the group you are in, the page you are on */
export function chosenIn (g: HTMLElement): HTMLElement | null {
  // (data-nav-chosen: an item that says it comes first, such as the menu's Now playing with a remote)
  const el = g.querySelector<HTMLElement>('[data-nav-chosen]')
    ?? g.querySelector<HTMLElement>('.active, .playing, [aria-current="page"], [aria-selected="true"]')
  return el && el.matches(FOCUSABLE) && shown(el) ? el : null
}

/** Where coming into a group lands: where you last were in it, else its chosen item (or that first, if it says so) */
export function entry (g: HTMLElement): HTMLElement | null {
  const first = g.dataset.navEntry ? chosenIn(g) : null
  if (first) return first
  const m = memory.get(g.dataset.navGroup ?? '')
  if (m) {
    if (m.el.isConnected && g.contains(m.el) && shown(m.el)) return m.el
    if (m.id) {
      const el = g.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(m.id)}"]`)
      if (el && shown(el)) return el
    }
  }
  return chosenIn(g)
}

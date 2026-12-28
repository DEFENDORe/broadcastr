// Getting around without a mouse: the keyboard, a game controller, and later a TV remote.
//
//   Arrows   move the focus to the nearest control in that direction, like a TV interface.
//            Components that use the arrows themselves (the guide, a seek bar, a text box) take
//            them first and are left alone.
//   Tab      hops between regions (side rail → groups → player → toolbar → guide…) instead of
//            walking every item of a long list. Shift+Tab goes back.
//   F6       (controller: LB / RB) hops between the big panes: side rail, groups, the page itself.
//   Page Up / Page Down  (controller: LT / RT) jump a screenful along the list the focus is in.
//   Enter    activates. Escape / Back goes back; with nothing to go back to, it steps out a pane
//            (the guide → its groups → the side rail).
//
// A few attributes describe the page to this file (nothing else needs to know how it works):
//
//   data-nav-group="name"   A list or grid that counts as one region. Coming into it lands on the
//                           item you were last on (or its selected one), and Tab leaves it whole.
//   data-nav-section="name" One of the page's big panes (side rail, groups, main). Up and down stay
//                           inside a pane; left and right (and F6) cross between them.
//   data-nav-id="…"         Identifies an item in a group, so "where you were" survives the list
//                           being rebuilt (coming back from a movie's page to the same poster).
//   data-nav-atomic         A control with controls inside it that counts as a single stop
//                           (the small player: Enter opens it full screen).
//   data-nav-scope          Everything outside is out of reach while this is on screen
//                           (dialogs, the full-screen player).
//   data-nav-entry="chosen" A group that always opens on its chosen item (the side menu on the page
//                           you are on, the groups on the group you are in), not where you last were.
//                           "always": the same for a row of buttons whose first wish is one of them (Watch
//                           on a game's card), but coming into the page doesn't lead to it.
//   data-nav-lines          Read line by line, like a form: up and down go to the next line, and move
//                           the page when there is text to read before the next control.
//                           With a tabindex it is a stop itself: up and down read it to its end.
//   data-nav-read           Moves the page in the same way, but its controls are laid out in columns,
//                           so up and down stay in the one you are in (Activity).
//   data-nav-top            The first row of a page, under a picture of what the highlight is on: the page
//                           stays at its top there, or that picture would be half out of sight.
//   data-nav-leave          A page opened from another one: Back leaves it, rather than stepping out
//                           to the menus. data-nav-back marks such a page's own Back button, which
//                           is pressed instead.
//   data-nav-default        Where the focus goes when it has nowhere else to be.

import { keysMode, padMode } from './mode'
import { listening, shell } from '../shell/shell'
import { toast } from '../app/state'
import { isTextBox } from './keyboard'
import { isCouch } from './couch'
import { glide, headingTo, remaining } from './glide'
import { bump } from './highlight'
import { shift } from './feel'
import { distance, readFirst, type Dir, type Rect } from './nearest'

const FOCUSABLE =
  '[data-nav], button:not([disabled]):not([tabindex="-1"]), a[href], summary, input:not([type=hidden]):not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'

/**
 * Under a <details> that is closed (its <summary> is not: that is what opens it). Newer browsers keep its
 * place for it, so it has a size all the same, but it can't be seen and won't take the focus.
 */
function folded (el: HTMLElement) {
  const box = el.closest('details, summary')
  return box instanceof HTMLDetailsElement && !box.open
}

/** Where a control is on screen. A switch is a hidden checkbox inside its label: the label stands in for it. */
function rectOf (el: HTMLElement): DOMRect {
  const r = el.getBoundingClientRect()
  if ((r.width < 2 || r.height < 2) && el instanceof HTMLInputElement) {
    const l = el.closest('label')
    if (l) return l.getBoundingClientRect()
  }
  return r
}

/** On the page, and able to have the focus: a button that has gone dead can't, and takes it nowhere */
function shown (el: HTMLElement) {
  return !el.matches(':disabled') && visible(el)
}

function visible (el: HTMLElement) {
  const r = rectOf(el)
  if (r.width === 0 || r.height === 0) return false
  return getComputedStyle(el).visibility !== 'hidden' && !folded(el)
}

const inView = (r: DOMRect) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth

function scrollerOf (el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p)
    if (
      /(auto|scroll)/.test(cs.overflowY + cs.overflowX)
      && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)
    ) {
      return p
    }
  }
  return null
}

/**
 * On screen, or merely scrolled out of view in a list that is on screen (so a long list can be walked to its end).
 * The list may be a row that is itself further down a page, as on Home.
 */
function reachable (el: HTMLElement): boolean {
  if (inView(rectOf(el))) return true
  const s = scrollerOf(el)
  return !!s && reachable(s)
}

/** Not buried inside a control that counts as one stop */
const standalone = (el: HTMLElement) => !el.parentElement?.closest('[data-nav-atomic]')

/** Restrict navigation to the topmost open dialog (or the full-screen player), if any. */
function scope (): HTMLElement | Document {
  const scopes = document.querySelectorAll<HTMLElement>('[data-nav-scope]')
  return scopes.length ? scopes[scopes.length - 1] : document
}
/** For a dialog that listens to the whole page's keys: are they its own, or is something open over it? */
export function isTopScope (el: Element | null) {
  const top = scope()
  return !!el && top instanceof Element && (top === el || el.contains(top) || top.contains(el))
}
const within = (sc: HTMLElement | Document, el: Element) => sc === document || (sc as HTMLElement).contains(el)

const stops = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => shown(el) && standalone(el))

const groupOf = (el: Element | null) => el?.closest<HTMLElement>('[data-nav-group]') ?? null
const sectionOf = (el: Element | null) => el?.closest<HTMLElement>('[data-nav-section]') ?? null
const MENUS = ['rail', 'groups']
const isMenu = (section: HTMLElement | null) => MENUS.includes(section?.dataset.navSection ?? '')
/** In the side menu or the groups, rather than on the page itself */
const inMenu = (el: Element | null) => isMenu(sectionOf(el))

// ---- Where you were: the last item focused in each group, and a short trail of recent stops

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
const sections = new Map<string, Stop>()
const trail: Stop[] = []

function remember (el: HTMLElement) {
  const g = groupOf(el)
  const stop: Stop = {
    el,
    group: g?.dataset.navGroup,
    id: el.dataset.navId,
    scoped: !!el.closest('[data-nav-scope]'),
    menu: inMenu(el),
  }
  lostAt = 0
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

function find (stop: Stop, sc: HTMLElement | Document): HTMLElement | null {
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
function chosenIn (g: HTMLElement): HTMLElement | null {
  // (data-nav-chosen: an item that says it comes first, such as the menu's Now playing with a remote)
  const el = g.querySelector<HTMLElement>('[data-nav-chosen]')
    ?? g.querySelector<HTMLElement>('.active, .playing, [aria-current="page"], [aria-selected="true"]')
  return el && el.matches(FOCUSABLE) && shown(el) ? el : null
}

/** Where coming into a group lands: where you last were in it, else its chosen item (or that first, if it says so) */
function entry (g: HTMLElement): HTMLElement | null {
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

/**
 * Slides everything around an item so it sits comfortably on screen: not just in view but with a
 * few of its neighbours beyond it, so you can always see what the next press brings. In the middle
 * of a long list that keeps the highlight still while the list moves, the way a TV interface does.
 */
function reveal (el: HTMLElement) {
  const r = rectOf(el)
  if (r.width < 2 && r.height < 2) return
  // Where it will be once what is already sliding has stopped
  const going = remaining(el)
  let x = r.left - going.x
  let y = r.top - going.y
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    const down = box.scrollHeight > box.clientHeight + 1
    const across = box.scrollWidth > box.clientWidth + 1
    if (!down && !across) continue
    const cs = getComputedStyle(box)
    const view = box.getBoundingClientRect()
    const to = headingTo(box)
    let top = to.top
    let left = to.left
    if (down && /(auto|scroll)/.test(cs.overflowY)) top += shift(y - view.top, r.height, box.clientHeight, 0.3)
    if (across && /(auto|scroll)/.test(cs.overflowX)) left += shift(x - view.left, r.width, box.clientWidth, 0.2)
    // The first row of a page with a picture above it that says what the highlight is on: the page stays at its
    // top while all of that row is to be seen there
    const first = down && el.closest('[data-nav-top]')
    if (first && box.contains(first)) {
      const below = first.getBoundingClientRect().bottom - going.y - view.top + to.top
      if (below <= box.clientHeight + 4) top = 0
    }
    const toTop = Math.min(Math.max(0, top), box.scrollHeight - box.clientHeight)
    const toLeft = Math.min(Math.max(0, left), box.scrollWidth - box.clientWidth)
    if (toTop !== to.top || toLeft !== to.left) glide(box, { top: toTop, left: toLeft })
    // (the boxes further out see it where this one puts it)
    y -= toTop - to.top
    x -= toLeft - to.left
  }
}

function focus (el: HTMLElement) {
  el.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
  // (a pane that fills the page starts at its top, where it is)
  if (!el.matches('[data-nav-lines][tabindex="-1"]')) reveal(el)
}

/** Since when the focus has had nowhere to be (0: it has somewhere) */
let lostAt = 0
/** A button often goes dead only while it does its work: give it this long to come back (ms) */
const DEAD_FOR = 400
/** A page that is still loading is worth waiting for this long before settling for something else on it */
const PATIENCE = 1500

/**
 * Somewhere sensible when the focus has nowhere to be (the page changed under it, a dialog opened
 * or closed). False when there is nowhere yet. `now`: a key was pressed, so don't wait for better.
 */
function recoverFocus (now = false): boolean {
  if (!lostAt) lostAt = performance.now()
  const patient = !now && performance.now() - lostAt < PATIENCE
  const ok = recover(patient)
  if (ok) lostAt = 0
  return ok
}

/** The control nearest to this one, whichever way */
function closest (to: HTMLElement, list: HTMLElement[]): HTMLElement | null {
  const a = rectOf(to)
  const far = (el: HTMLElement) => {
    const b = rectOf(el)
    return Math.hypot((a.left + a.right - b.left - b.right) / 2, (a.top + a.bottom - b.top - b.bottom) / 2)
  }
  let found: HTMLElement | null = null
  let least = Infinity
  for (const el of list) {
    const d = far(el)
    if (d < least) { least = d; found = el }
  }
  return found
}

function recover (patient: boolean): boolean {
  const sc = scope()
  if (sc !== document) {
    // A dialog or the full-screen player: start inside it
    const el = sc as HTMLElement
    // (something that was open over a dialog has closed, a PIN that was asked for: back to where you were in it)
    if (el.matches('[role="dialog"], .dialog')) {
      for (let i = trail.length - 1; i >= 0; i--) {
        const was = trail[i].el
        if (was !== el && was.isConnected && el.contains(was) && shown(was)) { focus(was); return true }
      }
    }
    const there = (selector: string) => [...el.querySelectorAll<HTMLElement>(selector)].find(shown)
    const first = there('[data-nav-default]') ?? (el.matches('[tabindex]') ? el : null) ??
      there('[autofocus], input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea')
      ?? there('.btn:not(.ghost):not([disabled])')
      ?? stops(el)[0]
    if (first) { focus(first); return true }
  }
  const main = () => {
    for (const d of sc.querySelectorAll<HTMLElement>('[data-nav-default]')) {
      if (!shown(d) || !inView(d.getBoundingClientRect())) continue
      // Back from a title's page or a genre: to that among the rows, not to the first of them. (Come to from the
      // menu, the page begins at its beginning.)
      if (!trail[trail.length - 1]?.menu && !d.matches(FOCUSABLE) && d.dataset.navGroup === undefined) {
        for (let i = trail.length - 1; i >= 0; i--) {
          const was = trail[i].id && !trail[i].menu ? find(trail[i], sectionOf(d) ?? d) : null
          if (was) return was
        }
      }
      const t = d.matches(FOCUSABLE) ? d : (d.dataset.navGroup !== undefined ? entry(d) : null) ?? stops(d)[0]
      if (t) return t
    }
    return null
  }
  // The button you were on went dead (a guide was moved to the top: no further up): to what is next to it
  const last = trail[trail.length - 1]?.el
  if (last?.isConnected && within(sc, last) && last.matches(':disabled') && visible(last)) {
    if (patient && performance.now() - lostAt < DEAD_FOR) return false
    const beside = closest(last, stops(sectionOf(last) ?? sc))
    if (beside) { focus(beside); return true }
  }
  // Back to where you were: past anything that was in a dialog that has closed, to the last place
  // on the page itself. If that has gone too (the page changed), the page's main thing.
  let page = true
  for (let i = trail.length - 1; i >= 0; i--) {
    const stop = trail[i]
    // TV layout: the menus are only for going to on purpose, so losing your place never opens one
    if (isCouch() && sc === document && stop.menu) continue
    const el = find(stop, sc)
    // (of a row of tabs the chosen one: it may have been changed from elsewhere)
    if (el) { focus(chosen(el, null)); return true }
    // Back on the page with the list you were in, but not yet scrolled to where you were
    if (
      patient
      && !stop.scoped
      && stop.group
      && stop.id
      && sc.querySelector(`[data-nav-group="${CSS.escape(stop.group)}"]`)
    ) {
      return false
    }
    if (page && !stop.scoped) {
      page = false
      const t = main()
      if (t) { focus(t); return true }
    }
  }
  const t = main()
  if (t) { focus(t); return true }
  // The page's main thing is there but still empty, or the page itself is still on its way
  if (patient) return false
  const first = stops(sc).find(reachable)
  if (first) { focus(first); return true }
  return false
}

/** For one of a set of tabs (or a switch with several positions), come to from outside it: the chosen one */
function chosen (el: HTMLElement, from: Element | null): HTMLElement {
  const set = el.closest('.seg, [role="tablist"]')
  if (!set || (from && set.contains(from))) return el
  const on = set.querySelector<HTMLElement>('.on, [aria-selected="true"], [aria-checked="true"]')
  return on && on.matches(FOCUSABLE) && shown(on) ? on : el
}

/** Where coming into a pane lands: where you last were in it, else its main thing, else its first control */
function sectionEntry (sec: HTMLElement): HTMLElement | null {
  const fixed = sec.dataset.navEntry === 'chosen' ? sec : sec.querySelector<HTMLElement>('[data-nav-entry="chosen"]')
  const now = fixed && chosenIn(fixed)
  if (now) return now
  const m = sections.get(sec.dataset.navSection ?? '')
  const was = m && find(m, sec)
  if (was && was !== sec && sec.contains(was)) return was
  const d = sec.matches('[data-nav-default]') ? sec : sec.querySelector<HTMLElement>('[data-nav-default]')
  if (d && shown(d)) {
    const t = d.matches(FOCUSABLE) ? d : (d.dataset.navGroup !== undefined ? entry(d) : null) ?? stops(d)[0]
    if (t) return t
  }
  // A list in it: its selected item (the groups pane opens on the group you're in, not its search box)
  for (const g of [
    ...(sec.matches('[data-nav-group]') ? [sec] : []),
    ...sec.querySelectorAll<HTMLElement>('[data-nav-group]'),
  ]) {
    const e = entry(g)
    if (e) return e
  }
  const first = stops(sec).find(reachable)
  if (first) return chosen(first, null)
  // Nothing in it to choose, only to read: the pane itself, so up and down move the page
  return sec.matches('[data-nav-lines][tabindex]') ? sec : null
}

/** The pane beside this one in the TV layout, where the groups wait off screen until they are wanted */
function besidePane (dir: 'left' | 'right'): HTMLElement | null {
  const cur = sectionOf(document.activeElement)?.dataset.navSection
  const there = (name: string) => {
    const s = document.querySelector<HTMLElement>(`[data-nav-section="${name}"]`)
    return s && shown(s) ? sectionEntry(s) : null
  }
  if (dir === 'left') return cur === 'rail' ? null : cur === 'groups' ? there('rail') : there('groups') ?? there('rail')
  return cur === 'rail' ? there('groups') ?? pageEntry() : cur === 'groups' ? pageEntry() : null
}

/**
 * Where coming into the page itself lands (past the side menu and the groups). `main`: on its main thing,
 * wherever you last were
 */
function pageEntry (main = false): HTMLElement | null {
  const panes = [...document.querySelectorAll<HTMLElement>('[data-nav-section]')]
    .filter((s) => !isMenu(s) && !s.querySelector('[data-nav-section]:not([data-nav-section="groups"])') && shown(s))
  if (main) {
    const d = panes.flatMap((s) => [...s.querySelectorAll<HTMLElement>('[data-nav-default]')]).find(shown)
    return d ? d.matches(FOCUSABLE) ? d : stops(d)[0] ?? null : null
  }
  for (const s of panes) { const el = sectionEntry(s); if (el) return el }
  return null
}

let entering = 0
/** Tries (of 50 ms) after which a pane that was to be entered and isn't on the page is taken for not coming */
const GONE = 5

/**
 * Moves the focus into the page, or one pane of it, once that has something to focus: for a press
 * that changes what is on the page (a page picked in the side menu, a group, a settings section).
 * Gives up quietly if the person moves on first, and only the latest one counts. `main`: onto the
 * page's main thing (Now playing), not where you last were on it.
 */
export function enterPage (pane?: string, main = false) {
  const from = document.activeElement
  const turn = ++entering
  let tries = 0
  const go = () => {
    if (turn !== entering) return
    if (document.activeElement !== from && from?.isConnected && document.activeElement !== document.body) return
    const section = pane ? document.querySelector<HTMLElement>(`[data-nav-section="${pane}"]`) : null
    // (a pane that isn't there after a moment isn't coming: Movies browsed as rows has no list of categories.
    // Then the page itself is what is entered)
    const el = pane
      ? (section && shown(section) ? sectionEntry(section) : !section && tries > GONE ? pageEntry(false) : null)
      : pageEntry(main && tries < 24)
    // (a list that is still loading has nothing in it: wait a little for that, don't settle for its
    // toolbar; nor, for as long, for a pane that has nothing to choose yet)
    const loading = el === section ? tries < 10 : el?.closest('[data-nav-group="toolbar"]') && tries < 24
    if (el && el !== from && !loading) { focus(el); return }
    if (++tries < 40) setTimeout(go, 50)
  }
  // (after the press itself has been dealt with, and the page has changed)
  setTimeout(go, 30)
}

/** On to the next big pane (side rail → groups → the page), or back */
export function hopSection (back: boolean): boolean {
  const sc = scope()
  // (the innermost panes: a page that has its own panes isn't one itself)
  const all = [...sc.querySelectorAll<HTMLElement>('[data-nav-section]')].filter((s) =>
    !s.querySelector('[data-nav-section]') && shown(s) && inView(s.getBoundingClientRect()) && sectionEntry(s))
  if (all.length < 2) return false
  const cur = sectionOf(document.activeElement)
  const i = cur ? all.indexOf(cur) : -1
  const next = all[(i + (back ? -1 : 1) + all.length) % all.length]
  const el = sectionEntry(next)
  if (!el) return false
  focus(el)
  return true
}

/**
 * Back with nothing to go back to steps outwards one pane: from the page (the guide, the posters)
 * to its groups, from the groups to the side menu. False if already in the side menu.
 */
function focusOutward (): boolean {
  if (scope() !== document) return false
  const cur = sectionOf(document.activeElement)?.dataset.navSection
  const order = cur === 'rail' ? [] : cur === 'groups' ? ['rail'] : ['groups', 'rail']
  for (const name of order) {
    const pane = document.querySelector<HTMLElement>(`[data-nav-section="${name}"]`)
    // (in the TV layout the groups are off screen until the focus comes to them)
    if (!pane || !shown(pane) || !(isCouch() || inView(pane.getBoundingClientRect()))) continue
    const el = sectionEntry(pane)
    if (el) { focus(el); return true }
  }
  return false
}

const lost = (el: Element | null, sc: HTMLElement | Document) =>
  !el || el === document.body || !el.isConnected || !within(sc, el) || !shown(el as HTMLElement)

/** Pages and dialogs that are read line by line */
const LINES = '[data-nav-lines], .dialog'
/** …and those that are only moved when there is something to read */
const READ = LINES + ', [data-nav-read]'

/** Moves the page on when there is something to read before the next control that way. False: nothing to read. */
function readOn (dir: 'up' | 'down', form: HTMLElement, current: HTMLElement, next: HTMLElement | null): boolean {
  const box = form.scrollHeight > form.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(form).overflowY)
    ? form
    : scrollerAlong(form, true)
  if (!box) return false
  // Where things will be once what is already sliding has stopped
  const settled = (el: HTMLElement): Rect => {
    const r = rectOf(el)
    const going = remaining(el)
    return { left: r.left - going.x, top: r.top - going.y, right: r.right - going.x, bottom: r.bottom - going.y }
  }
  const view = box.getBoundingClientRect()
  // (a pane that has the focus itself, having no controls, is all there is to read)
  const pane = current.contains(form)
  const here = pane ? { ...settled(current), top: view.top, bottom: view.bottom } : settled(current)
  if (!readFirst(dir, here, next && !pane ? settled(next) : null, view)) return false
  const { top } = headingTo(box)
  const end = box.scrollHeight - box.clientHeight
  const to = Math.min(Math.max(0, top + (dir === 'down' ? 1 : -1) * box.clientHeight * 0.45), end)
  if (Math.abs(to - top) < 1) return false
  glide(box, { top: to })
  return true
}

/**
 * Moves the focus to the nearest control that way. `held`: the key is being held down, which runs
 * to the end of the list it is in and stops there; going on to something else takes a new press.
 */
function moveFocus (dir: Dir, held = false): boolean {
  const moved = step(dir, held)
  if (!moved) bump(dir)
  return moved
}

function step (dir: Dir, held: boolean): boolean {
  const sc = scope()
  const current = document.activeElement as HTMLElement | null
  // Nothing to move from: the first press shows where you are
  if (lost(current, sc)) return recoverFocus(true)
  // A card that is itself a stop, with buttons inside (Activity's stream cards): right steps into them
  if (dir === 'right') {
    const inner = stops(current!).filter((el) => el !== current && reachable(el))
    if (inner.length) { focus(inner[0]); return true }
  }
  const a = rectOf(current!)
  const vertical = dir === 'up' || dir === 'down'
  // A pane that had nothing to choose from when it was entered, and has now
  if (vertical && current!.matches('[data-nav-lines][tabindex]')) {
    const first = stops(current!)[0]
    if (first) { focus(first); return true }
  }
  const wide = vertical && a.width > innerWidth * 0.45
  const home = groupOf(current)
  const form = vertical ? current!.closest<HTMLElement>(READ) : null
  const lines = !!form?.matches(LINES)
  // Up and down stay inside the pane you're in (the groups column isn't "above" the guide)…
  const pane = vertical ? sectionOf(current) : null
  const all = [...sc.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el !== current && !current!.contains(el))
  const part = sectionOf(current)
  // (whether one can be had is asked of the nearest, then of the next nearest: it takes the styles of everything
  // around it, and asked of each of the 700 posters of Movies first, a press took a slow TV half a second)
  const nearest = (list: HTMLElement[]) => {
    const found: { el: HTMLElement, far: number }[] = []
    for (const el of list) {
      let far = distance(dir, a, rectOf(el), { wide, lines, beside: !vertical && sectionOf(el) === part })
      if (far === null) continue
      if (home && !lines && groupOf(el) === home) far *= 0.6
      found.push({ el, far })
    }
    found.sort((x, y) => x.far - y.far)
    return found.find(({ el }) => shown(el) && standalone(el) && reachable(el))?.el ?? null
  }
  // …unless there is nothing more in it that way, and then only to what belongs to no pane
  // (the player bar along the bottom), never sideways into another pane
  let best = pane
    ? nearest(all.filter((el) => pane.contains(el))) ?? nearest(all.filter((el) => !sectionOf(el)))
    : nearest(all)
  // (what is in no pane comes after everything there is to read in this one)
  const ahead = best && pane && !pane.contains(best) ? null : best
  if (form && vertical && readOn(dir, form, current!, ahead)) return true
  const couch = isCouch() && sc === document
  // The TV layout's panes lie side by side whatever is on screen: the groups (slid away) are
  // always left of the page, the side menu left of them
  if (couch && !vertical && !held && (!best || inMenu(current) || inMenu(best))) {
    const el = besidePane(dir as 'left' | 'right')
    if (el) { focus(el); return true }
  }
  if (!best) return false
  if (held && (groupOf(best) !== home || sectionOf(best) !== sectionOf(current))) return false
  // Coming into another pane sideways: back to where you last were in it (the guide, not whatever
  // happens to sit level with the group you were on)
  const from = sectionOf(current), to = sectionOf(best)
  if (!vertical && to && to !== from && sections.has(to.dataset.navSection ?? '')) {
    const was = sectionEntry(to)
    if (was && reachable(was)) best = was
  }
  // Coming to a row of tabs or a switch: land on the one that is chosen
  best = chosen(best, current)
  // Coming into another list or grid: land where you last were in it
  const g = groupOf(best)
  if (g && g !== home) best = entry(g) ?? best
  focus(best)
  return true
}

/** The nearest box around a control that scrolls that way (up and down, or sideways) */
function scrollerAlong (el: HTMLElement, vertical: boolean): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p)
    const scrolls = /(auto|scroll)/.test(vertical ? cs.overflowY : cs.overflowX)
    const room = vertical ? p.scrollHeight - p.clientHeight : p.scrollWidth - p.clientWidth
    if (scrolls && room > 1) return p
  }
  return null
}

/**
 * A page at a time (Page Up / Page Down; a controller's triggers): the focus jumps about a
 * screenful along the list it is in and stays in its column, so a long list of channels, groups
 * or posters doesn't have to be walked one item at a time. A row that only scrolls sideways is
 * paged sideways. A list that fits on screen has one page: the jump is to its first or last item.
 * False when there is nothing further that way.
 */
function pageFocus (back: boolean): boolean {
  const sc = scope()
  const current = document.activeElement as HTMLElement | null
  if (lost(current, sc)) return recoverFocus(true)
  const a = rectOf(current!)
  const down = scrollerAlong(current!, true)
  const scroller = down ?? scrollerAlong(current!, false)
  const box = scroller ?? groupOf(current)
  if (!box || !within(sc, box)) return false
  const others = stops(box).filter((el) => el !== current && !current!.contains(el))
  // Which way the list runs: the way it scrolls, else the way its items are laid out
  const stacked = others.some((el) => {
    const b = rectOf(el)
    return Math.abs(b.top + b.height / 2 - (a.top + a.height / 2)) > 2
  })
  const vertical = scroller ? !!down : stacked
  const view = box.getBoundingClientRect()
  // A little less than what is on screen, so the last item of one page is still in sight on the next
  const shownSize = vertical
    ? Math.min(view.bottom, innerHeight) - Math.max(view.top, 0)
    : Math.min(view.right, innerWidth) - Math.max(view.left, 0)
  const page = Math.max(vertical ? a.height : a.width, shownSize * 0.85)
  const along = (r: DOMRect) => vertical ? r.top + r.height / 2 : r.left + r.width / 2
  const across = (r: DOMRect) => vertical ? r.left + r.width / 2 : r.top + r.height / 2
  const from = along(a)
  const aim = from + (back ? -page : page)
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of others) {
    const b = rectOf(el)
    const at = along(b)
    // Only what is further that way: the rest of the row you are on doesn't count
    if (back ? at > from - 2 : at < from + 2) continue
    const score = Math.abs(at - aim) + Math.abs(across(b) - across(a)) * 0.5
    if (score < bestScore) { bestScore = score; best = el }
  }
  if (!best) return false
  // The list moves by as much as the focus does, so the highlight stays where it was on screen
  // (at either end the list can't move that far, and the highlight goes to the edge instead)
  const moved = along(rectOf(best)) - from
  if (scroller) {
    const to = headingTo(scroller)
    glide(scroller, vertical ? { top: to.top + moved } : { left: to.left + moved })
  }
  focus(best)
  return true
}

/** Tab: on to the next region, not the next item of the same list */
function tab (back: boolean): boolean {
  const sc = scope()
  const seq = stops(sc).filter((el) => el.tabIndex >= 0)
  if (!seq.length) return false
  let cur = document.activeElement as HTMLElement | null
  if (lost(cur, sc)) return recoverFocus(true)
  const atom = cur!.parentElement?.closest<HTMLElement>('[data-nav-atomic]')
  if (atom) cur = atom
  let i = seq.indexOf(cur!)
  if (i < 0) {
    // Not a Tab stop itself (the guide's Now button, say): go from where it sits in the page
    i = seq.findIndex((el) => cur!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    i = i < 0 ? seq.length : i
    if (!back) i -= 1
  }
  const home = groupOf(cur)
  const step = back ? -1 : 1
  let j = i + step
  while (home && seq[j] && groupOf(seq[j]) === home) j += step
  let next = seq[(j + seq.length) % seq.length]
  if (!seq[j] && home && groupOf(next) === home) return false // the only region there is
  const g = groupOf(next)
  if (g && g !== home) next = entry(g) ?? seq.find((el) => groupOf(el) === g) ?? next
  if (next === cur) return false
  focus(next)
  return true
}

const isTextInput = (el: Element | null) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
  (el.tagName === 'INPUT'
    && !['checkbox', 'radio', 'button', 'range', 'submit'].includes((el as HTMLInputElement).type)))

/**
 * Back with nothing left to close, in the side menu. In a TV app it ends what plays, the last thing that is
 * still open. Then, mostly, that is the end of the line (a bump); but a TV system that expects its apps to be
 * left that way (Android) gets that: on a second press, so one Back too many doesn't end it all.
 */
let leaveAsked = -Infinity
function atTheTop (closeVideo: () => boolean) {
  const leave = shell?.leave
  if (leave && performance.now() - leaveAsked < 3000) { leave(); return }
  if (leave) leaveAsked = performance.now()
  if (shell?.tv && closeVideo()) {
    // The menu's Now playing goes with it: the highlight stays in the menu, or Back would mean something else
    const at = document.activeElement
    if (at?.matches('.rail-np')) {
      const page = at.closest('[data-nav-group]')?.querySelector<HTMLElement>('[aria-current="page"]')
      if (page) focus(page)
    }
    toast(leave ? 'Video closed. Press Back again to leave broadcastr' : 'Video closed')
    return
  }
  bump('left')
  if (leave) toast('Press Back again to leave broadcastr')
}

/** A controller types on our own keyboard (A opens it): the device's own is told to stay away from this box */
function noSystemKeyboard (box: HTMLElement) {
  if (!padMode() || !isTextBox(box) || box.inputMode === 'none') return
  if (box.inputMode === 'numeric') box.dataset.keys = 'digits'
  box.inputMode = 'none'
}

/** `onBack` leaves what is open, `closeVideo` ends what plays. False when there was nothing to leave or end. */
export function installSpatialNav (onBack: () => boolean, closeVideo: () => boolean) {
  // Said before the box has the focus, not when it gets it. A console's page may be without the system's focus
  // (input/focusEvents.ts): then the browser tells of no focus, we find out a frame later, and by then the
  // console's keyboard is up. That was the Xbox's own keyboard on Search, straight from Home.
  const focus = HTMLElement.prototype.focus
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    noSystemKeyboard(this)
    focus.call(this, options)
  }
  document.addEventListener('focusin', (e) => {
    if (!(e.target instanceof HTMLElement) || e.target === document.body) return
    remember(e.target)
    // (and a box that got the focus some other way: a tap, the browser's own doing)
    noSystemKeyboard(e.target)
    // Which pane has the focus, for the styles: the TV layout opens the one you are in
    const pane = e.target.closest('[data-nav-scope]') ? undefined : sectionOf(e.target)?.dataset.navSection
    if (pane) document.documentElement.dataset.pane = pane
  })

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
    const t = e.target as HTMLElement
    const dirs: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
    if (e.key in dirs) {
      if (t.tagName === 'TEXTAREA') return
      // On the picture in full screen they skip and change channel (app/shortcuts.ts), also while its
      // controls are showing; Enter is the way to those
      if (t.matches('.player-frame.full')) return
      // A drop-down: the arrows move on (they'd silently change its value otherwise); Enter or Space opens it
      if (t.tagName === 'SELECT') {
        moveFocus(dirs[e.key], e.repeat)
        e.preventDefault()
        return
      }
      // A text box keeps left and right for the caret, until the caret is at that end
      if (isTextInput(t) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const i = t as HTMLInputElement
        let at: number | null = null
        try {
          at = i.selectionStart === i.selectionEnd ? i.selectionStart : null
        } catch { /* a kind of input without a caret */ }
        if (at === null || (e.key === 'ArrowLeft' ? at > 0 : at < i.value.length)) return
      }
      // A slider keeps left and right for itself (until it is at that end); up and down move on
      if (t instanceof HTMLInputElement && t.type === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const v = Number(t.value)
        if (e.key === 'ArrowLeft' ? v > Number(t.min || 0) : v < Number(t.max || 100)) return
      }
      if (moveFocus(dirs[e.key], e.repeat) || (t instanceof HTMLInputElement && t.type === 'range')) e.preventDefault()
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      // (the guide pages its own rows and takes these first; a box of text keeps them for its caret)
      if (t.tagName === 'TEXTAREA') return
      if (pageFocus(e.key === 'PageUp')) e.preventDefault()
      else bump(e.key === 'PageUp' ? 'up' : 'down')
    } else if (e.key === 'Tab') {
      if (tab(e.shiftKey)) e.preventDefault()
    } else if (e.key === 'F6') {
      if (hopSection(e.shiftKey)) e.preventDefault()
    } else if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
      const sc = scope()
      const shade = sc instanceof HTMLElement ? sc.closest<HTMLElement>('.dialog-backdrop') : null
      // A box with text in it keeps the keyboard's Escape for itself (a drop-down always has a value,
      // so it doesn't count). A controller's B is never kept: it would leave no way out. Nor is it in a dialog:
      // Escape closes those anywhere, and one whose box comes filled in (a name to change) could not be left.
      // (A box to search in clears first: SearchField takes the key before it gets here.)
      if (!shade && e.isTrusted && t.tagName !== 'SELECT' && isTextInput(t) && (t as HTMLInputElement).value) return
      e.preventDefault()
      // A dialog: what a click beside it does. (Only some of them are steps in the browser's history.)
      if (shade) { shade.click(); return }
      const own = sc === document ? document.querySelector<HTMLElement>('[data-nav-back]') : null
      if (own && shown(own)) { own.click(); return }
      // Keyboard and controller, like a TV app: on a page with panes, Back steps out one pane
      // (guide → groups → side menu) and stays put in the side menu. Full screen, a dialog and a
      // movie's page still close as before.
      const away = sc !== document || !!t.closest?.('.player-frame') ||
        (!inMenu(document.activeElement) && !!document.querySelector('[data-nav-leave]'))
        || !document.querySelector('[data-nav-section="rail"]')
      if (keysMode() && !away) {
        if (!focusOutward()) atTheTop(closeVideo)
        return
      }
      // (a page without the side menu: the sign-in screens, the first-run guide)
      const top = !onBack() && keysMode() && !focusOutward()
      if (top && shell?.leave && sc === document && !document.querySelector('[data-nav-section="rail"]')) {
        atTheTop(closeVideo)
      }
    } else if (e.key === 'Enter' && t instanceof HTMLElement) {
      const box = t instanceof HTMLInputElement && (t.type === 'checkbox' || t.type === 'radio')
      if (box || (t.dataset?.nav !== undefined && t.tagName !== 'BUTTON' && t.tagName !== 'A')) {
        e.preventDefault()
        t.click()
      }
    }
  })

  // The page can change under the focus (a list reloads, a dialog opens or closes, a page is left).
  // With the keyboard or a controller in use, the highlight must never just vanish.
  const check = () => {
    if (!keysMode() || !listening()) return
    if (lost(document.activeElement, scope())) recoverFocus()
  }
  setInterval(check, 250)
  // A press that opened something (a menu, a dialog) is followed into it at once, not when the next
  // look comes round
  window.addEventListener('keydown', () => { if (keysMode()) setTimeout(check, 40) }, true)
  // (most of the time it can be put right straight away: what had the focus has just gone)
  document.addEventListener('focusout', (e) => { if (!e.relatedTarget) setTimeout(check, 40) })
}
